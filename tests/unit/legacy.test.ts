import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateBasaltFolder, migrateSettingsFile } from '../../src/main/legacy'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'basaltctl-legacy-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('carrying over BasaltDeck', () => {
  it('renames BasaltDeck.json to basaltctl.json next to it', async () => {
    await writeFile(join(dir, 'BasaltDeck.json'), '{"version":1}')
    expect(await migrateSettingsFile(join(dir, 'basaltctl.json'))).toMatch(/carried over/)
    expect(await readdir(dir)).toEqual(['basaltctl.json'])
    expect(await readFile(join(dir, 'basaltctl.json'), 'utf8')).toBe('{"version":1}')
  })

  it('never overwrites an existing basaltctl.json, and does nothing without an old file', async () => {
    await writeFile(join(dir, 'BasaltDeck.json'), 'old')
    await writeFile(join(dir, 'basaltctl.json'), 'new')
    expect(await migrateSettingsFile(join(dir, 'basaltctl.json'))).toBeNull()
    expect(await readFile(join(dir, 'basaltctl.json'), 'utf8')).toBe('new')
    await rm(join(dir, 'BasaltDeck.json'))
    expect(await migrateSettingsFile(join(dir, 'basaltctl.json'))).toBeNull()
  })

  it('moves the profile configs with their token totals and the saved previous version', async () => {
    await mkdir(join(dir, 'basaltdeck'))
    await writeFile(join(dir, 'basaltdeck', 'p1.json'), '{}')
    await writeFile(join(dir, 'basaltdeck', 'p1.totals.json'), '{"written":19587}')
    await mkdir(join(dir, '.basaltdeck-previous', 'bin'), { recursive: true })
    await writeFile(join(dir, '.basaltdeck-previous', 'basaltdeck-previous.json'), '{"version":"0.7.2","items":["bin"]}')
    await mkdir(join(dir, '.basaltdeck-update'))

    expect(await migrateBasaltFolder(dir)).toEqual(['basaltdeck → basaltctl', '.basaltdeck-previous → .basaltctl-previous'])
    expect((await readdir(dir)).sort()).toEqual(['.basaltctl-previous', 'basaltctl'])
    expect(await readFile(join(dir, 'basaltctl', 'p1.totals.json'), 'utf8')).toBe('{"written":19587}')
    expect((await readdir(join(dir, '.basaltctl-previous'))).sort()).toEqual(['basaltctl-previous.json', 'bin'])
  })

  it('leaves both in place when the new folder already exists', async () => {
    await mkdir(join(dir, 'basaltdeck'))
    await mkdir(join(dir, 'basaltctl'))
    expect(await migrateBasaltFolder(dir)).toEqual([])
    expect((await readdir(dir)).sort()).toEqual(['basaltctl', 'basaltdeck'])
  })
})
