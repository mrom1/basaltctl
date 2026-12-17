import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../src/shared/settings'
import { SettingsStore } from '../../src/main/settingsStore'

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'basaltctl-'))
  file = join(dir, 'basaltctl.json')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('SettingsStore', () => {
  it('fills fields an older file lacks with their defaults', async () => {
    await writeFile(file, JSON.stringify({ version: 1, basaltDir: 'C:\\b' }), 'utf8')
    const store = new SettingsStore(file)
    await store.load()
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, basaltDir: 'C:\\b' })
  })

  it('starts from defaults without writing anything when the file is missing', async () => {
    const store = new SettingsStore(file)
    expect(await store.load()).toEqual([])
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(await readdir(dir)).toEqual([])
  })

  it('writes plain UTF-8 JSON without a byte-order mark and reads it back', async () => {
    await new SettingsStore(file).update({ basaltDir: 'D:\\Tools\\basalt' })
    const bytes = await readFile(file)
    expect(bytes[0]).toBe('{'.charCodeAt(0))

    const again = new SettingsStore(file)
    await again.load()
    expect(again.get().basaltDir).toBe('D:\\Tools\\basalt')
    expect(await readdir(dir)).toEqual(['basaltctl.json'])
  })

  it('reads a file saved with a byte-order mark, as Notepad writes it', async () => {
    await writeFile(file, '\uFEFF{"version":1,"basaltDir":"C:\\\\x"}', 'utf8')
    const store = new SettingsStore(file)
    expect(await store.load()).toEqual([])
    expect(store.get().basaltDir).toBe('C:\\x')
  })

  it('keeps keys it does not know, so a newer version\'s settings survive a save', async () => {
    await writeFile(file, JSON.stringify({ version: 1, basaltDir: null, futureThing: { a: 1 } }), 'utf8')
    const store = new SettingsStore(file)
    await store.load()
    await store.update({ basaltDir: 'C:\\y' })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 1, basaltDir: 'C:\\y', futureThing: { a: 1 } })
  })

  it('moves an invalid file aside instead of overwriting it, and says where', async () => {
    await writeFile(file, '{ not json', 'utf8')
    const store = new SettingsStore(file)
    const warnings = await store.load(new Date('2026-12-14T10:00:00Z'))

    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(warnings).toHaveLength(1)
    const aside = 'basaltctl.json.broken-2026-12-14T10-00-00-000Z'
    expect(warnings[0]).toContain(aside)
    expect(await readdir(dir)).toEqual([aside])
    expect(await readFile(join(dir, aside), 'utf8')).toBe('{ not json')
  })

  it('treats a wrong shape like invalid JSON', async () => {
    await writeFile(file, JSON.stringify({ version: 1, basaltDir: 42 }), 'utf8')
    const warnings = await new SettingsStore(file).load()
    expect(warnings[0]).toMatch(/basaltDir/)
  })

  it('merges a nested patch over the settings, keeping what the patch does not mention', async () => {
    const store = new SettingsStore(file)
    await store.load()
    await store.update({ app: { closeToTray: true } })
    const s = store.get()
    expect(s.app.closeToTray).toBe(true)
    // The rest of the section keeps its defaults; a shallow merge would have dropped them.
    expect(s.app.watchdog).toBe(true)
    expect(s.app.autoStart).toBe(false)
    expect(s.basaltDir).toBeNull()
  })

  it('replaces arrays whole, so a patch list is the new list', async () => {
    const store = new SettingsStore(file)
    await store.load()
    await store.update({ models: { extraDirs: ['D:\\one'] } })
    await store.update({ models: { extraDirs: ['E:\\two'] } })
    expect(store.get().models.extraDirs).toEqual(['E:\\two'])
  })
})
