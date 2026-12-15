import { describe, expect, it } from 'vitest'
import type { ServerState } from '../../src/shared/ipc'
import { parseSettings, SettingsSchema, type Settings } from '../../src/shared/settings'
import { MakeRoomWatcher } from '../../src/main/makeRoom'

function fakeServer(initial: Partial<ServerState>): { calls: string[]; getState(): ServerState; start(id: string, reason?: string | null): Promise<ServerState>; stop(reason?: string | null): Promise<ServerState> } {
  let state = { status: 'stopped', profileId: null, ...initial } as ServerState
  const calls: string[] = []
  return {
    calls,
    getState: () => state,
    start: async (id) => {
      calls.push(`start ${id}`)
      state = { ...state, status: 'ready', profileId: id }
      return state
    },
    stop: async () => {
      calls.push('stop')
      state = { ...state, status: 'stopped' }
      return state
    }
  }
}

const settings = (makeRoom: Partial<Settings['makeRoom']>): Settings => SettingsSchema.parse({ version: 1, makeRoom: { enabled: true, processes: ['Wow.exe'], ...makeRoom } })

describe('GPU handoff (MakeRoomWatcher)', () => {
  it('stops Basalt when a listed program starts and brings the profile back when it closes', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    let running = new Set<string>()
    const w = new MakeRoomWatcher(() => settings({ action: 'stop' }), server, () => {}, () => {}, async () => running)

    await w.tick()
    expect(server.calls).toEqual([])
    running = new Set(['wow.exe'])
    await w.tick()
    expect(server.calls).toEqual(['stop'])
    expect(w.getState()).toEqual({ detected: 'Wow.exe', active: true })
    await w.tick()
    expect(server.calls).toEqual(['stop'])
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['stop', 'start full'])
    expect(w.getState()).toEqual({ detected: null, active: false })
  })

  it('switches to the lighter profile and back', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    let running = new Set(['wow.exe'])
    const w = new MakeRoomWatcher(() => settings({ action: 'profile', profileId: 'light' }), server, () => {}, () => {}, async () => running)
    await w.tick()
    expect(server.calls).toEqual(['start light'])
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['start light', 'start full'])
  })

  it('does not restart the profile when there was nothing to switch (the lighter one already ran)', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'light' })
    let running = new Set(['wow.exe'])
    const w = new MakeRoomWatcher(() => settings({ action: 'profile', profileId: 'light' }), server, () => {}, () => {}, async () => running)
    await w.tick()
    expect(w.getState()).toEqual({ detected: 'Wow.exe', active: false })
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual([])
  })

  it('leaves the user\'s own change alone when the program closes', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    let running = new Set(['wow.exe'])
    const w = new MakeRoomWatcher(() => settings({ action: 'stop' }), server, () => {}, () => {}, async () => running)
    await w.tick()
    expect(server.calls).toEqual(['stop'])
    // While the game runs, the user starts another profile by hand.
    await server.start('other')
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['stop', 'start other'])
    expect(server.getState().profileId).toBe('other')
  })

  it('never runs two checks at once', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    const notes: string[] = []
    let release: () => void = () => {}
    const slow = new Promise<void>((r) => (release = r))
    const w = new MakeRoomWatcher(() => settings({ action: 'stop' }), server, () => {}, (_t, b) => notes.push(b), async () => {
      await slow
      return new Set(['wow.exe'])
    })
    const a = w.tick()
    const b = w.tick()
    release()
    await Promise.all([a, b])
    expect(server.calls).toEqual(['stop'])
    expect(notes).toHaveLength(1)
  })

  it('leaves Basalt alone when it was not running, and when the program closes', async () => {
    const server = fakeServer({ status: 'stopped' })
    let running = new Set(['wow.exe'])
    const w = new MakeRoomWatcher(() => settings({}), server, () => {}, () => {}, async () => running)
    await w.tick()
    expect(w.getState()).toEqual({ detected: 'Wow.exe', active: false })
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual([])
  })

  it('reads the old "gaming" settings into the new shape', () => {
    const r = parseSettings({ version: 1, gaming: { enabled: true, processes: ['Wow.exe'], action: 'profile', gamingProfileId: 'g1' } })
    expect(r.success).toBe(true)
    expect(r.data?.makeRoom).toEqual({ enabled: true, processes: ['Wow.exe'], action: 'profile', profileId: 'g1' })
    expect('gaming' in (r.data ?? {})).toBe(false)
  })
})
