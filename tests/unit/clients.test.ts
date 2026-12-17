import { describe, expect, it } from 'vitest'
import type { ServerState } from '@shared/ipc'
import { ProfileSchema, SettingsSchema } from '@shared/settings'
import { clientsInfo } from '../../src/main/clients'

const profile = (id: string, port: number, extra: Record<string, unknown> = {}): ReturnType<typeof ProfileSchema.parse> =>
  ProfileSchema.parse({ id, name: id, model: `C:\\m\\${id}.basalt`, alias: id, port, ...extra })

const settings = SettingsSchema.parse({
  version: 1,
  activeProfileId: 'a',
  lanKey: 'key',
  profiles: [profile('a', 9001), profile('b', 9002, { maxContext: 32768, lan: true })]
})

const state = (patch: Partial<ServerState>): ServerState => ({
  status: 'stopped', profileId: null, profileName: null, port: null, apiKey: null, pid: null, startedAt: null, readyAt: null,
  loadPercent: null, exitCode: null, error: null, reason: null, conflict: null, paused: null, adjusted: null, ...patch
})

describe('clientsInfo', () => {
  it("uses the active profile's port when nothing runs", () => {
    expect(clientsInfo(settings, state({}))).toMatchObject({ port: 9001, alias: 'a', running: false, apiKey: null })
  })

  it('uses the port and profile of the server this window runs', () => {
    expect(clientsInfo(settings, state({ status: 'ready', profileId: 'b', port: 9002 }))).toMatchObject({ port: 9002, alias: 'b', contextLength: 32768, apiKey: 'key' })
  })

  it("takes a Basalt started elsewhere's settings from the profile on its port, not the active one", () => {
    const info = clientsInfo(settings, state({ status: 'external', port: 9002, profileName: 'served-name' }))
    expect(info).toMatchObject({ port: 9002, alias: 'served-name', contextLength: 32768, lan: true, apiKey: 'key', running: true })
  })
})
