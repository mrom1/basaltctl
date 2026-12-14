import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveSettingsPath, type PathInputs } from '../../src/main/paths'

const appData = join('C:', 'Users', 'u', 'AppData', 'Roaming')
const base: PathInputs = {
  argv: ['basaltctl.exe'],
  env: { PORTABLE_EXECUTABLE_DIR: join('D:', 'Tools') },
  isPackaged: true,
  execPath: join('C:', 'Temp', 'unpacked', 'basaltctl.exe'),
  cwd: join('C:', 'work'),
  appData,
  fileExists: () => false
}

describe('resolveSettingsPath', () => {
  it('keeps settings in %APPDATA%\\basaltctl by default', () => {
    expect(resolveSettingsPath(base)).toEqual({ path: join(appData, 'basaltctl', 'basaltctl.json'), portable: false })
  })

  it('uses the file next to the portable exe (not its temp folder) when there is one: portable mode', () => {
    const r = resolveSettingsPath({ ...base, fileExists: (p) => p === join('D:', 'Tools', 'basaltctl.json') })
    expect(r).toEqual({ path: join('D:', 'Tools', 'basaltctl.json'), portable: true })
  })

  it('treats an old BasaltDeck.json next to the exe as portable mode too (it is renamed on start)', () => {
    const r = resolveSettingsPath({ ...base, fileExists: (p) => p === join('D:', 'Tools', 'BasaltDeck.json') })
    expect(r).toEqual({ path: join('D:', 'Tools', 'basaltctl.json'), portable: true })
  })

  it('looks next to an unpacked packaged executable when there is no portable launcher', () => {
    const exeDir = join('C:', 'Temp', 'unpacked')
    const r = resolveSettingsPath({ ...base, env: {}, fileExists: (p) => p === join(exeDir, 'basaltctl.json') })
    expect(r).toEqual({ path: join(exeDir, 'basaltctl.json'), portable: true })
  })

  it('uses .dev-data in the working directory for a dev run', () => {
    expect(resolveSettingsPath({ ...base, isPackaged: false }).path).toBe(join('C:', 'work', '.dev-data', 'basaltctl.json'))
  })

  it('lets --settings= override everything', () => {
    const r = resolveSettingsPath({ ...base, argv: ['x', '--settings=E:\\s.json'], fileExists: () => true })
    expect(r).toEqual({ path: 'E:\\s.json', portable: false })
  })
})
