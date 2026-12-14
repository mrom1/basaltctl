import { describe, expect, it } from 'vitest'
import type { ServerState } from '../../src/shared/ipc'
import { SettingsSchema, type Settings } from '../../src/shared/settings'
import { GamingWatcher } from '../../src/main/gaming'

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

const settings = (gaming: Partial<Settings['gaming']>): Settings => SettingsSchema.parse({ version: 1, gaming: { enabled: true, processes: ['Wow.exe'], ...gaming } })

describe('GamingWatcher', () => {
  it('stops Basalt when the game starts and brings the profile back when it closes', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    let running = new Set<string>()
    const w = new GamingWatcher(() => settings({ action: 'stop' }), server, () => {}, () => {}, async () => running)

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

  it('switches to the gaming profile and back', async () => {
    const server = fakeServer({ status: 'ready', profileId: 'full' })
    let running = new Set(['wow.exe'])
    const w = new GamingWatcher(() => settings({ action: 'profile', gamingProfileId: 'gaming' }), server, () => {}, () => {}, async () => running)
    await w.tick()
    expect(server.calls).toEqual(['start gaming'])
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual(['start gaming', 'start full'])
  })

  it('leaves Basalt alone when it was not running, and when the game closes', async () => {
    const server = fakeServer({ status: 'stopped' })
    let running = new Set(['wow.exe'])
    const w = new GamingWatcher(() => settings({}), server, () => {}, () => {}, async () => running)
    await w.tick()
    expect(w.getState()).toEqual({ detected: 'Wow.exe', active: false })
    running = new Set()
    await w.tick()
    expect(server.calls).toEqual([])
  })
})
