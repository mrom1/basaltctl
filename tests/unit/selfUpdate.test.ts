import { describe, expect, it } from 'vitest'
import { parseRunningPrograms } from '../../src/main/gpu'
import { compareAppVersions, relaunchArgs, toAppReleases } from '../../src/main/selfUpdate'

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
  })
})

describe('running programs for GPU handoff', () => {
  it('one row per program, most VRAM first, without Basalt, this app and Windows\' own', () => {
    const text = [
      'Wow|20128|3812622336|World of Warcraft',
      'Wow|20999|104857600|',
      'UnrealEditor|300|0|MyProject - Unreal Editor',
      'basalt|25516|19117604864|',
      'basaltctl|1|0|basaltctl',
      'explorer|2|0|',
      'NVIDIA Overlay|9824|106006691840|',
      'firefox|14440|438304768|Hugging Face – Mozilla Firefox'
    ].join('\r\n')
    expect(parseRunningPrograms(text, 32607)).toEqual([
      { exe: 'Wow.exe', title: 'World of Warcraft', vramMib: 3736 },
      { exe: 'firefox.exe', title: 'Hugging Face – Mozilla Firefox', vramMib: 418 },
      { exe: 'UnrealEditor.exe', title: 'MyProject - Unreal Editor', vramMib: 0 }
    ])
  })
})
