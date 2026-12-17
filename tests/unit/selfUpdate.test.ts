import { describe, expect, it } from 'vitest'
import { parseRunningPrograms } from '../../src/main/gpu'
import { compareAppVersions, psQuote, relaunchArgs, rightName, toAppReleases, updatedExePath, updatedFrom } from '../../src/main/selfUpdate'

const release = (tag: string, extra: object = {}): never =>
  ({
    tag_name: tag, body: `notes ${tag}`, draft: false, prerelease: false, published_at: '2026-12-20T00:00:00Z', html_url: `https://github.com/mrom1/basaltctl/releases/tag/${tag}`,
    assets: [{ name: `basaltctl-${tag.slice(1)}-portable.exe`, browser_download_url: `https://x/${tag}.exe`, size: 111, digest: 'sha256:abc123' }],
    ...extra
  }) as never

describe('basaltctl releases', () => {
  it('keeps published releases with a portable exe, newest first, with the digest as SHA-256', () => {
    const list = toAppReleases([
      release('v0.1.1'),
      release('v0.2.0'),
      release('v0.3.0', { prerelease: true }),
      release('v0.1.5', { assets: [{ name: 'source.zip', browser_download_url: 'x', size: 1 }] })
    ])
    expect(list.map((r) => r.version)).toEqual(['0.2.0', '0.1.1'])
    expect(list[0]).toMatchObject({ assetUrl: 'https://x/v0.2.0.exe', assetSize: 111, sha256: 'abc123' })
  })

  it('offers pre-releases only to testers who include previews', () => {
    const json = [release('v0.1.1'), release('v0.2.0-preview.1', { prerelease: true }), release('v0.2.0-preview.2', { prerelease: true })]
    expect(toAppReleases(json).map((r) => r.version)).toEqual(['0.1.1'])
    expect(toAppReleases(json, true).map((r) => r.version)).toEqual(['0.2.0-preview.2', '0.2.0-preview.1', '0.1.1'])
    // The final version comes before its previews, so a tester gets it.
    expect(toAppReleases([...json, release('v0.2.0')], true)[0]?.version).toBe('0.2.0')
  })

  it('orders app versions with previews before their final version', () => {
    const sorted = ['0.2.0', '0.1.1', '0.2.0-preview.10', '0.2.0-preview.2', '0.2.1', '0.2.0-preview.1'].sort(compareAppVersions)
    expect(sorted).toEqual(['0.1.1', '0.2.0-preview.1', '0.2.0-preview.2', '0.2.0-preview.10', '0.2.0', '0.2.1'])
    expect(compareAppVersions('v0.1.0', '0.1.0')).toBe(0)
  })

  it('takes a release without a digest (older GitHub assets) with sha256 null', () => {
    const [r] = toAppReleases([release('v1.0.0', { assets: [{ name: 'basaltctl-1.0.0-portable.exe', browser_download_url: 'u', size: 5 }] })])
    expect(r?.sha256).toBeNull()
  })

  it('restarts with the user\'s own switches and the profile to resume', () => {
    const argv = ['C:\\Temp\\x\\basaltctl.exe', '--settings=D:\\s.json', '--offscreen', '--resume-profile=old', 'stray', '--type=renderer']
    expect(relaunchArgs(argv, 'p1')).toEqual(['--settings=D:\\s.json', '--offscreen', '--resume-profile=p1'])
    expect(relaunchArgs(argv, null)).toEqual(['--settings=D:\\s.json', '--offscreen'])
    expect(relaunchArgs(['exe', '--updated-from=C:\\a.exe', '--hidden'], null)).toEqual(['--hidden'])
  })

  it('gives an exe named like a release download the new release\'s name, and keeps any other name', () => {
    expect(updatedExePath('D:\\Tools\\basaltctl-0.1.0-portable.exe', '0.2.0')).toBe('D:\\Tools\\basaltctl-0.2.0-portable.exe')
    expect(updatedExePath('D:\\Tools\\basaltctl-0.2.0-preview.1-portable.exe', '0.2.0')).toBe('D:\\Tools\\basaltctl-0.2.0-portable.exe')
    expect(updatedExePath('D:\\Tools\\basaltctl.exe', '0.2.0')).toBe('D:\\Tools\\basaltctl.exe')
    expect(updatedExePath('D:\\Tools\\my basaltctl-0.1.0-portable.exe', '0.2.0')).toBe('D:\\Tools\\my basaltctl-0.1.0-portable.exe')
    expect(updatedExePath('D:\\Tools\\basaltctl-0.1.0-portable (1).exe', '0.2.0')).toBe('D:\\Tools\\basaltctl-0.1.0-portable (1).exe')
  })

  it('knows when an exe carries another version\'s release name (an older basaltctl updated it)', () => {
    expect(rightName('D:\\Tools\\basaltctl-0.1.0-portable.exe', '0.3.0')).toBe('D:\\Tools\\basaltctl-0.3.0-portable.exe')
    expect(rightName('D:\\Tools\\basaltctl-0.3.0-portable.exe', '0.3.0')).toBeNull()
    expect(rightName('D:\\Tools\\BASALTCTL-0.3.0-PORTABLE.EXE', '0.3.0')).toBeNull()
    expect(rightName('D:\\Tools\\basaltctl.exe', '0.3.0')).toBeNull()
    expect(relaunchArgs(['exe', '--rename-failed', '--hidden'], null)).toEqual(['--hidden'])
  })

  it('reads the old path after an update that renamed the exe', () => {
    expect(updatedFrom(['exe', '--hidden', '--updated-from=D:\\Tools\\basaltctl-0.1.0-portable.exe'])).toBe('D:\\Tools\\basaltctl-0.1.0-portable.exe')
    expect(updatedFrom(['exe', '"--updated-from=C:\\My Apps\\x.exe"'.replace(/^"|"$/g, '')])).toBe('C:\\My Apps\\x.exe')
    expect(updatedFrom(['exe'])).toBeNull()
  })
})

describe('running programs for GPU handoff', () => {
  it('one row per program, most VRAM first, without Basalt, this app and Windows\' own', () => {
    const text = [
      'Render|1001|3812622336|Render Studio',
      'Render|1002|104857600|',
      'Editor|1003|0|Project - Editor',
      'basalt|1004|19117604864|',
      'basaltctl|1|0|basaltctl',
      'explorer|2|0|',
      'NVIDIA Overlay|1005|106006691840|',
      'browser|1006|438304768|Start page – Browser'
    ].join('\r\n')
    expect(parseRunningPrograms(text, 32607)).toEqual([
      { exe: 'Render.exe', title: 'Render Studio', vramMib: 3736 },
      { exe: 'browser.exe', title: 'Start page – Browser', vramMib: 418 },
      { exe: 'Editor.exe', title: 'Project - Editor', vramMib: 0 }
    ])
  })
})

describe('helper command line', () => {
  it('escapes PowerShell string metacharacters in paths', () => {
    expect(psQuote('C:\\a$b"c`d')).toBe('C:\\a`$b`"c``d')
    expect(psQuote('plain path')).toBe('plain path')
  })
})
