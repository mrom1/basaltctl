import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveSettingsPath, type PathInputs } from '../../src/main/paths'

const base: PathInputs = {
  argv: ['BasaltDeck.exe'],
  env: {},
  isPackaged: true,
  execPath: join('C:', 'Temp', 'unpacked', 'BasaltDeck.exe'),
  cwd: join('C:', 'work')
}

describe('resolveSettingsPath', () => {
  it('puts the file next to the portable exe, not in the temp folder it unpacks to', () => {
    const r = resolveSettingsPath({ ...base, env: { PORTABLE_EXECUTABLE_DIR: join('D:', 'Tools') } })
    expect(r).toEqual({ path: join('D:', 'Tools', 'BasaltDeck.json'), portable: true })
  })

  it('puts the file next to an unpacked packaged executable', () => {
    expect(resolveSettingsPath(base)).toEqual({ path: join('C:', 'Temp', 'unpacked', 'BasaltDeck.json'), portable: false })
  })

  it('uses .dev-data in the working directory for a dev run, even if the portable variable leaks in', () => {
    const r = resolveSettingsPath({ ...base, isPackaged: false, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' } })
    expect(r.path).toBe(join('C:', 'work', '.dev-data', 'BasaltDeck.json'))
  })

  it('lets --settings= override everything', () => {
    const r = resolveSettingsPath({ ...base, argv: ['x', '--settings=E:\\s.json'], env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' } })
    expect(r).toEqual({ path: 'E:\\s.json', portable: false })
  })
})
