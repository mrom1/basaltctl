import { access, copyFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, runStreaming } from './util/exec'
import { readRequirements } from './requirements'
import { download, downloadVerified, extractZip, getJson, USER_AGENT } from './util/download'

export type Report = (message: string, fraction?: number | null) => void

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * A Python 3.12+ to create the venv with: the portable one in <basalt>\python, the py launcher,
 * then python on PATH. Null when there is none.
 */
export async function findPython(dir: string): Promise<string[] | null> {
  for (const cmd of [[join(dir, 'python', 'python.exe')], ['py', '-3.12'], ['py', '-3'], ['python']]) {
    const [file, ...pre] = cmd as [string, ...string[]]
    const r = await run(file, [...pre, '-c', 'import sys; print(sys.version_info[0], sys.version_info[1])'], { timeoutMs: 15_000 })
    if (r.code !== 0) continue
    const [major, minor] = r.stdout.trim().split(' ').map(Number)
    if (major === 3 && (minor ?? 0) >= 12) return cmd
  }
  return null
}

/**
 * A portable Python 3.12 (python-build-standalone, the build uv and Hermes use) unpacked into
 * <basalt>\python: no installer, no admin rights, nothing on PATH.
 */
export async function installPortablePython(dir: string, report: Report): Promise<string> {
  const rel = await getJson<{ assets: { name: string; browser_download_url: string }[] }>('https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest')
  const asset = rel.assets
    .filter((a) => /^cpython-3\.12\.\d+\+\d+-x86_64-pc-windows-msvc-install_only\.tar\.gz$/.test(a.name))
    .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))[0]
  if (!asset) throw new Error('No portable Python 3.12 for Windows in the latest python-build-standalone release.')
  const sums = rel.assets.find((a) => a.name === 'SHA256SUMS')
  let sha: string | null = null
  if (sums) {
    const text = await (await fetch(sums.browser_download_url, { headers: { 'User-Agent': USER_AGENT } })).text()
    sha = text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find(([, name]) => name === asset.name)?.[0] ?? null
  }
  const work = await mkdtemp(join(tmpdir(), 'basaltctl-python-'))
  const target = join(dir, 'python')
  try {
    const archive = join(work, asset.name)
    await downloadVerified(asset.browser_download_url, archive, sha, `Python ${asset.name.split('-')[1]}`, report, 0, 0.6)
    report('Unpacking Python', 0.65)
    // Windows' tar reads .tar.gz too; the archive holds one folder, python\.
    await extractZip(archive, work)
    await rm(target, { recursive: true, force: true })
    // robocopy, not rename: the temp folder may be on another drive than Basalt. Codes below 8 are success.
    const r = await run('robocopy', [join(work, 'python'), target, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { timeoutMs: 10 * 60_000 })
    if (r.code === null || r.code >= 8) throw new Error(`Copying Python failed (robocopy ${r.code}).`)
    const python = join(target, 'python.exe')
    if (!(await exists(python))) throw new Error('Unpacking Python failed: no python.exe.')
    report(`Python ready in ${target}`, 0.7)
    return python
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** Creates <basalt>\.venv when missing (getting a portable Python first if none is installed) and installs Basalt's packages. */
export async function installVenv(dir: string, report: Report): Promise<void> {
  const venvPython = join(dir, '.venv', 'Scripts', 'python.exe')
  if (!(await exists(venvPython))) {
    const [file, ...pre] = ((await findPython(dir)) ?? [await installPortablePython(dir, report)]) as [string, ...string[]]
    report(`Creating .venv with ${[file, ...pre].join(' ')}`, null)
    const r = await run(file, [...pre, '-m', 'venv', join(dir, '.venv')], { timeoutMs: 5 * 60_000 })
    if (r.code !== 0) throw new Error(`Creating the venv failed: ${r.stderr.trim() || r.spawnError}`)
  }
  const reqs = await readRequirements(dir)
  if (!reqs) throw new Error(`${dir} has no requirements.txt or pyproject.toml to install packages from.`)
  report(`Installing the packages in ${reqs.file}`, null)
  let pipError: string | null = null
  const code = await runStreaming(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', ...reqs.specs], (line) => {
    if (/^ERROR:/.test(line)) pipError ??= line.replace(/^ERROR:\s*/, '')
    report(line, null)
  }, { cwd: dir })
  // pip's first ERROR line names the cause; the full output stays in the task's log.
  if (code !== 0) throw new Error(`pip install failed (exit code ${code})${pipError ? `: ${pipError}` : '.'}`)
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

  const work = await mkdtemp(join(tmpdir(), 'basaltctl-ffmpeg-'))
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
