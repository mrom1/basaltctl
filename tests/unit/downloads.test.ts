import { describe, expect, it } from 'vitest'
import { parseSettings } from '../../src/shared/settings'

const pending = {
  repo: 'owner/name',
  revision: 'abc123',
  gated: false,
  pack: { path: 'sub/Model-Q8.basalt', bytes: 1234, sha256: 'f'.repeat(64) },
  destDir: 'D:\\models',
  addStarterProfiles: true
}

describe('pending downloads in the settings', () => {
  it('defaults to none, also for settings written before downloads were recorded', () => {
    const r = parseSettings({ version: 1, models: { extraDirs: ['D:\\x'], extraFiles: [], repos: {}, checksums: {} } })
    expect(r.success).toBe(true)
    expect(r.data?.models.downloads).toEqual([])
    expect(r.data?.models.extraDirs).toEqual(['D:\\x'])
    expect(parseSettings({ version: 1 }).data?.models.downloads).toEqual([])
  })

  it('keeps a recorded download across a save and load', () => {
    const r = parseSettings({ version: 1, models: { downloads: [pending] } })
    expect(r.success).toBe(true)
    const again = parseSettings(JSON.parse(JSON.stringify(r.data)))
    expect(again.data?.models.downloads).toEqual([pending])
  })
})
