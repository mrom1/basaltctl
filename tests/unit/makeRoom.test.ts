import { describe, expect, it } from 'vitest'
import { LIGHT, planHandoff } from '../../src/shared/handoff'
import type { MakeRoomState, ServerState } from '../../src/shared/ipc'
import { parseSettings, SettingsSchema, type Measured, type Profile, type Settings } from '../../src/shared/settings'
import { MakeRoomWatcher, type HandoffDeps } from '../../src/main/makeRoom'
import type { StartOptions } from '../../src/main/server'

const profile: Profile = SettingsSchema.parse({
  version: 1,
  profiles: [{ id: 'full', name: 'Full', model: 'm.basalt', alias: 'm', maxContext: 524_288, maxRunning: 8, vramReserveMib: 8192, conversationCacheMib: 8192, vision: 'dynamic' }]
}).profiles[0]!
const measured: Measured = { vramMib: 21_700, ramMib: 24_500, vramTotalMib: 32_607, ramTotalMib: 65_000, at: 0 }

describe('planHandoff', () => {
  it('does nothing while there is room', () => {
    expect(planHandoff(profile, measured, { vramFreeMib: 8000, ramFreeMib: 20_000, programVramMib: 3700 })).toEqual({ kind: 'none' })
  })

  it('starts again keeping room to grow into when VRAM is short: Basalt shrinks to what the program left', () => {
    const plan = planHandoff(profile, measured, { vramFreeMib: 1200, ramFreeMib: 20_000, programVramMib: 3700 })
    // The reserve is the room to grow into, not on top of the profile's: Basalt takes what is free at its start.
    expect(plan).toMatchObject({ kind: 'adjust', changes: { vramReserveMib: 3072 } })
  })

  it('gives a program that ran out of VRAM room for what it holds as well', () => {
    const plan = planHandoff(profile, measured, { vramFreeMib: 100, ramFreeMib: 20_000, programVramMib: 3000 })
    expect(plan).toMatchObject({ kind: 'adjust', changes: { vramReserveMib: 6144 } })
  })

  it('pauses when Basalt would keep too little VRAM to start well (it refuses to start at all below a point)', () => {
    // Another program holds most of the card: started again, Basalt would get 0.5 + 9 - 3 = 6.5 GB of its usual 9.
    const tight = { ...measured, vramMib: 9000 }
    expect(planHandoff(profile, tight, { vramFreeMib: 500, ramFreeMib: 20_000, programVramMib: 200 })).toMatchObject({ kind: 'adjust' })
    expect(planHandoff(profile, tight, { vramFreeMib: 0, ramFreeMib: 20_000, programVramMib: 1500 })).toMatchObject({ kind: 'pause' })
  })

  it('pauses rather than giving so much VRAM that Basalt gets slow', () => {
    expect(planHandoff(profile, measured, { vramFreeMib: 100, ramFreeMib: 20_000, programVramMib: 12_000 })).toMatchObject({ kind: 'pause' })
    // Known usage: keeping less than 55 % of it is not worth it.
    const small = { ...measured, vramMib: 9000 }
    expect(planHandoff(profile, small, { vramFreeMib: 0, ramFreeMib: 20_000, programVramMib: 2000 })).toMatchObject({ kind: 'pause' })
  })

  it('uses the light settings when RAM is short, and only those', () => {
    const plan = planHandoff(profile, measured, { vramFreeMib: 8000, ramFreeMib: 3000, programVramMib: 3700 })
    expect(plan).toMatchObject({ kind: 'adjust', changes: { maxRunning: LIGHT.maxRunning, maxContext: LIGHT.maxContext, vision: 'off', conversationCacheMib: 2048 } })
    expect('vramReserveMib' in (plan.kind === 'adjust' ? plan.changes : {})).toBe(false)
  })

  it('pauses when even the light settings would not free enough RAM, or the profile is light already', () => {
    expect(planHandoff(profile, measured, { vramFreeMib: 8000, ramFreeMib: 500, programVramMib: 0 })).toMatchObject({ kind: 'pause' })
    const light = { ...profile, maxRunning: 1, maxContext: 32_768, vision: 'off' as const, conversationCacheMib: null }
    expect(planHandoff(light, measured, { vramFreeMib: 8000, ramFreeMib: 3000, programVramMib: 0 })).toMatchObject({ kind: 'pause' })
  })
})

/** A server whose state the tests can read, recording what it was asked to do. */
function fakeServer(initial: Partial<ServerState>) {
  let state = { status: 'stopped', profileId: null, paused: null, adjusted: null, ...initial } as ServerState
  const calls: string[] = []
  return {
    calls,
    getState: () => state,
    set: (patch: Partial<ServerState>) => (state = { ...state, ...patch }),
    start: async (id: string, _reason?: string | null, opts?: StartOptions) => {
      calls.push(opts?.adjust ? `start ${id} adjusted` : `start ${id}`)
      state = { ...state, status: 'ready', profileId: id, paused: null, adjusted: opts?.adjust?.summary ?? null }
      return state
    },
    stop: async () => {
      calls.push('stop')
      state = { ...state, status: 'stopped', paused: null, adjusted: null }
      return state
    },
    pause: async (reason: string) => {
      calls.push('pause')
      state = { ...state, paused: reason }
      return true
    },
    resume: async () => {
      calls.push('resume')
      state = { ...state, paused: null }
      return 'loaded' as const
    }
  }
}

function setup(makeRoom: Partial<Settings['makeRoom']>, server: ReturnType<typeof fakeServer>) {
  const world = { running: new Set<string>(), vram: new Map<string, number>(), vramFree: 8000, ramFree: 20_000 }
  const settings = SettingsSchema.parse({ version: 1, profiles: [profile], measured: { full: measured }, makeRoom: { enabled: true, processes: ['Editor.exe'], ...makeRoom } })
  const states: MakeRoomState[] = []
  const deps: HandoffDeps = {
    getSettings: () => settings,
    server: server as unknown as HandoffDeps['server'],
    onChange: (s) => states.push(s),
    notify: () => {},
    processes: async () => world.running,
    programVram: async () => world.vram,
    free: () => ({ vramFreeMib: world.vramFree, ramFreeMib: world.ramFree })
  }
  return { w: new MakeRoomWatcher(deps), world, states }
}

describe('GPU handoff', () => {
  it('only watches while there is room, and acts once room runs out', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const { w, world } = setup({}, server)
    world.running = new Set(['editor.exe'])
    await w.tick()
    expect(server.calls).toEqual([])
    expect(w.getState()).toMatchObject({ detected: 'Editor.exe', active: true, done: 'watching' })
    world.vramFree = 1000
    await w.tick()
    expect(server.calls).toEqual(['start full adjusted'])
    expect(w.getState().done).toBe('adjusted')
    // Closing it brings the profile's own settings back.
    world.running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['start full adjusted', 'start full'])
  })

  it('pauses when RAM is too short even for the light settings, and loads again when the program closes', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const { w, world } = setup({}, server)
    world.running = new Set(['editor.exe'])
    world.ramFree = 400
    await w.tick()
    expect(server.calls).toEqual(['pause'])
    world.running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['pause', 'resume'])
  })

  it('pauses an adjusted Basalt when it is still short while the program runs', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const { w, world } = setup({}, server)
    world.running = new Set(['editor.exe'])
    world.ramFree = 3000
    await w.tick()
    expect(server.calls).toEqual(['start full adjusted'])
    world.ramFree = 1200
    await w.tick()
    expect(server.calls).toEqual(['start full adjusted', 'pause'])
  })

  it('reacts to any program holding enough VRAM, without a list', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const { w, world } = setup({ trigger: 'vram', vramMib: 2048, processes: [] }, server)
    world.vram = new Map([['browser.exe', 600]])
    await w.tick()
    expect(w.getState().detected).toBeNull()
    world.vram = new Map([['browser.exe', 600], ['render.exe', 5000]])
    world.vramFree = 0
    await w.tick()
    expect(w.getState()).toMatchObject({ detected: 'render.exe', done: 'adjusted' })
    world.vram = new Map([['browser.exe', 600]])
    await w.tick()
    expect(server.calls).toEqual(['start full adjusted', 'start full'])
  })

  it('leaves a change someone else made while the program ran', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const { w, world } = setup({ action: 'stop' }, server)
    world.running = new Set(['editor.exe'])
    await w.tick()
    expect(server.calls).toEqual(['stop'])
    await server.start('other')
    world.running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['stop', 'start other'])
  })

  it('does nothing when Basalt does not run', async () => {
    const server = fakeServer({ status: 'stopped' })
    const { w, world } = setup({}, server)
    world.running = new Set(['editor.exe'])
    await w.tick()
    world.running = new Set()
    await w.tick()
    expect(server.calls).toEqual([])
  })

  it('never runs two checks at once', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const { w, world } = setup({ action: 'stop' }, server)
    world.running = new Set(['editor.exe'])
    await Promise.all([w.tick(), w.tick()])
    expect(server.calls).toEqual(['stop'])
  })

  it('reads settings written by 0.2.0 (action "stop", no trigger) into the new shape', () => {
    const r = parseSettings({ version: 1, makeRoom: { enabled: true, processes: ['Editor.exe'], action: 'stop', profileId: null } })
    expect(r.success).toBe(true)
    expect(r.data?.makeRoom).toMatchObject({ enabled: true, processes: ['Editor.exe'], action: 'stop', trigger: 'list', vramMib: 2048 })
  })
})
