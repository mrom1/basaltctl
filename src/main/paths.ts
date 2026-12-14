import { dirname, join } from 'node:path'
import { SETTINGS_FILE_NAME } from '@shared/branding'

export interface PathInputs {
  argv: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  isPackaged: boolean
  execPath: string
  cwd: string
}

export interface SettingsLocation {
  path: string
  portable: boolean
}

/**
 * Where the one settings file lives. The app is a single portable exe, so its settings sit
 * next to it rather than in %APPDATA%:
 *  1. `--settings=PATH` on the command line, for tests and odd setups;
 *  2. the portable exe: electron-builder's launcher unpacks to a temp folder and names the
 *     exe's real folder in PORTABLE_EXECUTABLE_DIR;
 *  3. an unpacked packaged build: next to the executable;
 *  4. a dev run: `.dev-data/` in the working directory (git-ignored).
 */
export function resolveSettingsPath(i: PathInputs): SettingsLocation {
  const flag = i.argv.find((a) => a.startsWith('--settings='))
  if (flag) return { path: flag.slice('--settings='.length), portable: false }

  const portableDir = i.env['PORTABLE_EXECUTABLE_DIR']
  if (i.isPackaged && portableDir) return { path: join(portableDir, SETTINGS_FILE_NAME), portable: true }

  if (i.isPackaged) return { path: join(dirname(i.execPath), SETTINGS_FILE_NAME), portable: false }

  return { path: join(i.cwd, '.dev-data', SETTINGS_FILE_NAME), portable: false }
}
