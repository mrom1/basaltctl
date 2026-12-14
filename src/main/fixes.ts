import { access, copyFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, runStreaming } from './util/exec'
import { download, extractZip, getJson } from './util/download'

export type Report = (message: string, fraction?: number | null) => void

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** A Python 3.12+ to create the venv with: the py launcher first, then python on PATH. */
async function findPython(): Promise<string[]> {
  for (const cmd of [['py', '-3.12'], ['py', '-3'], ['python']]) {
    const [file, ...pre] = cmd as [string, ...string[]]
    const r = await run(file, [...pre, '-c', 'import sys; print(sys.version_info[0], sys.version_info[1])'], { timeoutMs: 15_000 })
    if (r.code !== 0) continue
    const [major, minor] = r.stdout.trim().split(' ').map(Number)
    if (major === 3 && (minor ?? 0) >= 12) return cmd
  }
  throw new Error('No Python 3.12 or newer found. Install it from python.org (with the py launcher), then try again.')
}

/** Creates <basalt>\.venv when missing and installs requirements.txt into it. */
export async function installVenv(dir: string, report: Report): Promise<void> {
  const venvPython = join(dir, '.venv', 'Scripts', 'python.exe')
  if (!(await exists(venvPython))) {
    const [file, ...pre] = (await findPython()) as [string, ...string[]]
    report(`Creating .venv with ${[file, ...pre].join(' ')}`, null)
    const r = await run(file, [...pre, '-m', 'venv', join(dir, '.venv')], { timeoutMs: 5 * 60_000 })
    if (r.code !== 0) throw new Error(`Creating the venv failed: ${r.stderr.trim() || r.spawnError}`)
  }
  report('Installing requirements.txt', null)
  const code = await runStreaming(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', join(dir, 'requirements.txt')], (line) => report(line, null), { cwd: dir })
  if (code !== 0) throw new Error(`pip install failed (exit code ${code}). The log above has the reason.`)
  report('Python environment ready', 1)
}

interface GhAsset {
  name: string
  browser_download_url: string
  size: number
}

/** Picks the newest FFmpeg 6-9 Windows x64 shared build from BtbN's "latest" release. */
export function pickFfmpegAsset(assets: GhAsset[]): GhAsset | null {
  let best: { asset: GhAsset; major: number; minor: number } | null = null
  for (const asset of assets) {
    const m = /^ffmpeg-n(\d+)\.(\d+)(?:\.\d+)?-latest-win64-gpl-shared-\d+\.\d+\.zip$/.exec(asset.name)
    if (!m) continue
    const major = Number(m[1])
    const minor = Number(m[2])
    if (major < 6 || major > 9) continue
    if (!best || major > best.major || (major === best.major && minor > best.minor)) best = { asset, major, minor }
  }
  return best?.asset ?? null
}

/** Downloads a shared FFmpeg build and puts its DLLs beside basalt.exe, where Basalt looks. */
export async function installFfmpeg(dir: string, report: Report): Promise<void> {
  report('Looking up the latest FFmpeg build', null)
  const release = await getJson<{ assets: GhAsset[] }>('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest')
  const asset = pickFfmpegAsset(release.assets)
  if (!asset) throw new Error('No FFmpeg 6-9 Windows x64 shared build found in BtbN/FFmpeg-Builds.')

  const work = await mkdtemp(join(tmpdir(), 'basaltdeck-ffmpeg-'))
  try {
    const zip = join(work, asset.name)
    await download(asset.browser_download_url, zip, (got, total) =>
      report(`Downloading ${asset.name}: ${(got / 1048576).toFixed(0)} MB`, total ? got / total : null)
    )
    report('Extracting', null)
    await extractZip(zip, join(work, 'x'))
    const [top] = await readdir(join(work, 'x'))
    if (!top) throw new Error('The FFmpeg archive was empty.')
    const binDir = join(work, 'x', top, 'bin')
    const dlls = (await readdir(binDir)).filter((f) => f.toLowerCase().endsWith('.dll'))
    for (const dll of dlls) await copyFile(join(binDir, dll), join(dir, 'bin', dll))
    report(`Copied ${dlls.length} FFmpeg DLLs to ${join(dir, 'bin')}. Restart Basalt to turn video on.`, 1)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}
