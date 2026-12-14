import { dirname, join } from 'node:path'
import { SETTINGS_FILE_NAME } from '@shared/branding'
import { LEGACY_SETTINGS_FILE } from './legacy'

export interface PathInputs {
  argv: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  isPackaged: boolean
  execPath: string
  cwd: string
  /** %APPDATA% (Electron's app.getPath('appData')). */
  appData: string
  fileExists: (path: string) => boolean
}

export interface SettingsLocation {
  path: string
  /** The settings sit next to the exe (portable mode). */
  portable: boolean
}

/**
 * Where the one settings file lives:
 *  1. `--settings=PATH` on the command line, for tests and odd setups;
 *  2. portable mode: a basaltctl.json (or an old BasaltDeck.json) already next to the exe. The portable exe's
 *     launcher unpacks to %TEMP% and names the exe's real folder in PORTABLE_EXECUTABLE_DIR;
 *  3. otherwise %APPDATA%\basaltctl\basaltctl.json, so the exe can live anywhere, even where it cannot write,
 *     and updates never touch the settings;
 *  4. a dev run: `.dev-data/` in the working directory (git-ignored).
 */
export function resolveSettingsPath(i: PathInputs): SettingsLocation {
  const flag = i.argv.find((a) => a.startsWith('--settings='))
  if (flag) return { path: flag.slice('--settings='.length), portable: false }

  if (!i.isPackaged) return { path: join(i.cwd, '.dev-data', SETTINGS_FILE_NAME), portable: false }

  const exeDir = i.env['PORTABLE_EXECUTABLE_DIR'] ?? dirname(i.execPath)
  if (i.fileExists(join(exeDir, SETTINGS_FILE_NAME)) || i.fileExists(join(exeDir, LEGACY_SETTINGS_FILE))) {
    return { path: join(exeDir, SETTINGS_FILE_NAME), portable: true }
  }
  return { path: join(i.appData, 'basaltctl', SETTINGS_FILE_NAME), portable: false }
}
