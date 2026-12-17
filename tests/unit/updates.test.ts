import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compareVersions, previousInstall, rollback, swapInstall, toReleases, windowsAssetName } from '../../src/main/updates'

describe('versions and releases', () => {
  it('compares versions numerically', () => {
    expect(compareVersions('0.7.10', '0.7.9')).toBe(1)
    expect(compareVersions('v0.7.3', '0.7.3')).toBe(0)
    expect(compareVersions('0.7', '0.7.1')).toBe(-1)
  })

  it('names the Windows archive per architecture', () => {
    expect(windowsAssetName('v0.7.3', 'x64')).toBe('basalt-v0.7.3-windows-x64.zip')
    expect(windowsAssetName('0.7.3', 'arm64')).toBe('basalt-v0.7.3-windows-arm64.zip')
  })

  it('keeps published releases, newest first, with their Windows asset', () => {
    const asset = (v: string): { name: string; browser_download_url: string; size: number } => ({ name: `basalt-v${v}-windows-x64.zip`, browser_download_url: `https://x/${v}`, size: 1 })
    const gh = (tag: string, extra: object = {}): never => ({ tag_name: tag, name: tag, body: `# ${tag}`, draft: false, prerelease: false, published_at: '2026-12-01T00:00:00Z', html_url: 'u', assets: [asset(tag.slice(1))], ...extra }) as never
    const list = toReleases([gh('v0.7.2'), gh('v0.7.3'), gh('v0.8.0', { prerelease: true }), gh('v0.6.0', { assets: [] })], 'x64')
    expect(list.map((r) => r.version)).toEqual(['0.7.3', '0.7.2', '0.6.0'])
    expect(list[0]?.assetUrl).toBe('https://x/0.7.3')
    expect(list[2]?.assetUrl).toBeNull()
  })
})

describe('swapInstall and rollback', () => {
  let dir: string
  let basalt: string

  const tree = async (root: string, version: string, extra: string[] = []): Promise<void> => {
    for (const d of ['bin', 'serve', 'docs', ...extra]) {
      await mkdir(join(root, d), { recursive: true })
      await writeFile(join(root, d, 'v.txt'), version)
    }
    await writeFile(join(root, 'requirements.txt'), 'numpy==1\n')
  }
  const versionOf = (sub: string): Promise<string> => readFile(join(basalt, sub, 'v.txt'), 'utf8')

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'basaltctl-upd-'))
    basalt = join(dir, 'basalt')
    await tree(basalt, '0.7.2', ['assets'])
    // What must survive: the venv, configs, models.
    await mkdir(join(basalt, '.venv'))
    await writeFile(join(basalt, '.venv', 'keep'), 'venv')
    await mkdir(join(basalt, 'basaltctl'))
    await writeFile(join(basalt, 'basaltctl', 'p.json'), '{}')
    await mkdir(join(basalt, 'models'))
    await writeFile(join(basalt, 'models', 'm.basalt'), 'weights')
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('swaps a release in, keeps user data, and remembers the old one', async () => {
    const src = join(dir, 'src')
    await tree(src, '0.7.3')
    await swapInstall(basalt, src, await readdir(src), ['bin', 'serve', 'docs', 'assets', 'requirements.txt'], '0.7.2')

    expect(await versionOf('bin')).toBe('0.7.3')
    expect(await readFile(join(basalt, '.venv', 'keep'), 'utf8')).toBe('venv')
    expect(await readFile(join(basalt, 'basaltctl', 'p.json'), 'utf8')).toBe('{}')
    expect(await readFile(join(basalt, 'models', 'm.basalt'), 'utf8')).toBe('weights')
    // "assets" belonged to the old release only; it moved out with it.
    expect((await readdir(basalt)).includes('assets')).toBe(false)
    expect(await previousInstall(basalt)).toMatchObject({ version: '0.7.2' })
  })

  it('rolls back, and rolling back again returns to the newer one', async () => {
    const src = join(dir, 'src')
    await tree(src, '0.7.3')
    await swapInstall(basalt, src, await readdir(src), ['bin', 'serve', 'docs', 'assets', 'requirements.txt'], '0.7.2')

    const noop = (): void => {}
    expect((await rollback(basalt, '0.7.3', noop)).version).toBe('0.7.2')
    expect(await versionOf('bin')).toBe('0.7.2')
    expect(await versionOf('assets')).toBe('0.7.2')
    expect(await readFile(join(basalt, 'models', 'm.basalt'), 'utf8')).toBe('weights')
    expect(await previousInstall(basalt)).toMatchObject({ version: '0.7.3' })

    expect((await rollback(basalt, '0.7.2', noop)).version).toBe('0.7.3')
    expect(await versionOf('bin')).toBe('0.7.3')
  })

  it('undoes a half-done swap when a move fails', async () => {
    const src = join(dir, 'src')
    await tree(src, '0.7.3')
    // "ghost" is listed as incoming but does not exist, so moving it in fails after bin/serve moved.
    await expect(swapInstall(basalt, src, ['bin', 'serve', 'ghost'], ['bin', 'serve'], '0.7.2')).rejects.toThrow(/undone/)
    expect(await versionOf('bin')).toBe('0.7.2')
    expect(await versionOf('serve')).toBe('0.7.2')
    expect(await previousInstall(basalt)).toBeNull()
    expect((await readdir(src)).sort()).toEqual(['bin', 'docs', 'requirements.txt', 'serve'])
  })

  it('never moves the venv or configs even if a release names them', async () => {
    const src = join(dir, 'src')
    await tree(src, '0.7.3', ['.venv', 'basaltctl'])
    await swapInstall(basalt, src, await readdir(src), ['bin'], '0.7.2')
    expect(await readFile(join(basalt, '.venv', 'keep'), 'utf8')).toBe('venv')
    expect(await readFile(join(basalt, 'basaltctl', 'p.json'), 'utf8')).toBe('{}')
  })

  it('never carries off models, the portable Python or the user\'s configs, even if a release ships those names', async () => {
    await mkdir(join(basalt, 'python'))
    await writeFile(join(basalt, 'python', 'python.exe'), 'py')
    await writeFile(join(basalt, 'basalt_config.json'), '{"mine":1}')
    await writeFile(join(basalt, 'basalt_config.totals.json'), '{"written":5}')
    const src = join(dir, 'src')
    await tree(src, '0.7.3', ['models', 'Python'])
    await writeFile(join(src, 'basalt_config.json'), '{"example":1}')
    await swapInstall(basalt, src, await readdir(src), ['bin', 'serve', 'docs', 'assets', 'requirements.txt'], '0.7.2')
    // A second update deletes the previous-install folder: nothing of the user's may be in it.
    const src2 = join(dir, 'src2')
    await tree(src2, '0.7.4', ['models'])
    await swapInstall(basalt, src2, await readdir(src2), ['bin', 'serve', 'docs', 'requirements.txt'], '0.7.3')

    expect(await versionOf('bin')).toBe('0.7.4')
    expect(await readFile(join(basalt, 'models', 'm.basalt'), 'utf8')).toBe('weights')
    expect(await readFile(join(basalt, 'python', 'python.exe'), 'utf8')).toBe('py')
    expect(await readFile(join(basalt, 'basalt_config.json'), 'utf8')).toBe('{"mine":1}')
    expect(await readFile(join(basalt, 'basalt_config.totals.json'), 'utf8')).toBe('{"written":5}')
  })
})
