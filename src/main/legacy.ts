import { access, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// The app was called BasaltDeck before it became basaltctl. These names are what that version left on disk.
export const LEGACY_SETTINGS_FILE = 'BasaltDeck.json'
export const LEGACY_BASALT_ITEMS = ['basaltdeck', '.basaltdeck-update', '.basaltdeck-previous']

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** Renames BasaltDeck.json next to the new settings file, when only the old one exists. */
export async function migrateSettingsFile(settingsPath: string): Promise<string | null> {
  const old = join(dirname(settingsPath), LEGACY_SETTINGS_FILE)
  if (basename(settingsPath) === LEGACY_SETTINGS_FILE || (await exists(settingsPath)) || !(await exists(old))) return null
  await rename(old, settingsPath)
  return `Settings carried over from ${LEGACY_SETTINGS_FILE} to ${basename(settingsPath)}.`
}

/**
 * Renames what BasaltDeck kept in the Basalt folder: the profile configs with Basalt's token totals
 * (basaltdeck → basaltctl) and a saved previous version (.basaltdeck-previous → .basaltctl-previous,
 * with its manifest). A half-finished update folder is removed. Nothing is overwritten.
 */
export async function migrateBasaltFolder(basaltDir: string): Promise<string[]> {
  const done: string[] = []
  const move = async (from: string, to: string): Promise<boolean> => {
    if (!(await exists(join(basaltDir, from))) || (await exists(join(basaltDir, to)))) return false
    await rename(join(basaltDir, from), join(basaltDir, to))
    done.push(`${from} → ${to}`)
    return true
  }
  await move('basaltdeck', 'basaltctl')
  if (await move('.basaltdeck-previous', '.basaltctl-previous')) {
    const dir = join(basaltDir, '.basaltctl-previous')
    if (await exists(join(dir, 'basaltdeck-previous.json'))) await rename(join(dir, 'basaltdeck-previous.json'), join(dir, 'basaltctl-previous.json'))
  }
  await rm(join(basaltDir, '.basaltdeck-update'), { recursive: true, force: true })
  return done
}
