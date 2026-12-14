import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { BasaltCandidate, ModelSuggestion } from '@shared/ipc'
import { inspectBasalt } from './basalt'
import type { Report } from './fixes'
import { checkUpdates } from './updates'
import { download, downloadVerified, extractZip, getJson } from './util/download'
import { run } from './util/exec'

const MB = 1048576

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

// ---- Finding Basalt ----------------------------------------------------------------------------

/** Folders worth looking at: beside the app, the usual install spots on every drive, Downloads. */
export async function candidateDirs(appDir: string | null): Promise<string[]> {
  const out: string[] = []
  const add = (d: string): void => {
    if (!out.some((x) => x.toLowerCase() === d.toLowerCase())) out.push(d)
  }
  if (appDir) {
    add(appDir)
    add(join(appDir, 'basalt'))
    add(join(dirname(appDir), 'basalt'))
  }
  const home = homedir()
  for (const base of [home, join(home, 'Downloads'), join(home, 'Desktop'), join(process.env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'Programs'), process.env['LOCALAPPDATA'] ?? '']) {
    if (base) await addMatching(base, add)
  }
  for (const drive of await fixedDrives()) {
    for (const base of [drive, join(drive, 'Apps'), join(drive, 'Tools'), join(drive, 'AI'), join(drive, 'Program Files')]) await addMatching(base, add)
  }
  return out
}

/** Subfolders named basalt or basalt-v* (an extracted release keeps its archive name). */
async function addMatching(base: string, add: (d: string) => void): Promise<void> {
  try {
    for (const e of await readdir(base, { withFileTypes: true })) {
      if (e.isDirectory() && /^basalt(-v[\d.]+.*)?$/i.test(e.name)) {
        add(join(base, e.name))
        // A zip extracted "into a folder of its name" nests: basalt-v0.7.3-windows-x64\basalt-v0.7.3-windows-x64.
        add(join(base, e.name, e.name))
      }
    }
  } catch {
    // not there or not readable
  }
}

async function fixedDrives(): Promise<string[]> {
  const drives: string[] = []
  for (const letter of 'CDEFGHIJ') {
    const root = `${letter}:\\`
    if (await exists(root)) drives.push(root)
  }
  return drives
}

/** The folder a running basalt.exe was started from, if one runs. */
async function runningBasaltDir(): Promise<string | null> {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "(Get-Process basalt -ErrorAction SilentlyContinue | Select-Object -First 1).Path"], { timeoutMs: 15_000 })
  const exe = r.stdout.trim()
  return exe ? dirname(dirname(exe)) : null
}

/** Basalt installs on this PC: folders holding bin\basalt.exe, each with the version it reports. */
export async function findInstalls(appDir: string | null, current: string | null): Promise<BasaltCandidate[]> {
  const dirs = await candidateDirs(appDir)
  const running = await runningBasaltDir()
  for (const d of [current, running]) if (d && !dirs.some((x) => x.toLowerCase() === d.toLowerCase())) dirs.unshift(d)
  const found: BasaltCandidate[] = []
  for (const dir of dirs) {
    if (!(await exists(join(dir, 'bin', 'basalt.exe')))) continue
    const info = await inspectBasalt(dir)
    found.push({ dir, version: info.version, error: info.error, current: !!current && dir.toLowerCase() === current.toLowerCase() })
  }
  return found
}

/** Where a new Basalt goes by default: beside the app's folder (C:\Apps\basaltctl → C:\Apps\basalt). */
export function defaultInstallDir(appDir: string | null): string {
  return appDir ? join(dirname(appDir), 'basalt') : join(homedir(), 'basalt')
}

// ---- Installing Basalt -----------------------------------------------------------------------------

/** Downloads the latest Windows release and puts it in targetDir (new, or empty). */
export async function installBasalt(targetDir: string, report: Report): Promise<string> {
  if (await exists(targetDir)) {
    if ((await readdir(targetDir)).length) throw new Error(`${targetDir} is not empty. Choose a new or empty folder.`)
  }
  const check = await checkUpdates(null)
  const release = check.latest
  if (!release?.assetUrl) throw new Error(check.error ?? 'No Windows release of Basalt found on GitHub.')

  // Work next to the target, so the final move is a rename on the same drive.
  const parent = dirname(targetDir)
  await mkdir(parent, { recursive: true })
  const work = join(parent, `.basaltctl-install-${Date.now()}`)
  try {
    const zip = join(work, basename(release.assetUrl))
    await download(release.assetUrl, zip, (got, total) => report(`Downloading Basalt ${release.version}: ${(got / MB).toFixed(0)} of ${((total ?? 0) / MB).toFixed(0)} MB`, total ? (got / total) * 0.85 : null))
    report('Extracting', 0.9)
    await extractZip(zip, join(work, 'x'))
    const top = await readdir(join(work, 'x'))
    const root = top.length === 1 && top[0] && (await exists(join(work, 'x', top[0], 'bin'))) ? join(work, 'x', top[0]) : join(work, 'x')
    if (!(await exists(join(root, 'bin', 'basalt.exe')))) throw new Error('The release archive has no bin\\basalt.exe.')
    if (await exists(targetDir)) {
      for (const name of await readdir(root)) await rename(join(root, name), join(targetDir, name))
    } else {
      await rename(root, targetDir)
    }
    report(`Basalt ${release.version} installed in ${targetDir}`, 1)
    return release.version
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// ---- Prerequisites -------------------------------------------------------------------------------

interface PyPiRelease {
  urls: { filename: string; url: string; digests: { sha256: string } }[]
}

/**
 * cuBLAS for CUDA 13 from NVIDIA's own wheels on PyPI (`nvidia-cublas`, `nvidia-cuda-runtime`), copied into
 * Basalt's bin folder where Windows finds them first. Basalt links the CUDA runtime statically and loads
 * cublas64_13.dll and cublasLt64_13.dll; the full toolkit is not needed (checked: with only these DLLs and no
 * CUDA on PATH, basalt.exe runs).
 */
export async function installCudaRuntime(basaltDir: string, report: Report): Promise<void> {
  const wanted = ['cublas64_13.dll', 'cublasLt64_13.dll', 'cudart64_13.dll']
  const work = await mkdtemp(join(tmpdir(), 'basaltctl-cuda-'))
  try {
    const packages = [['nvidia-cuda-runtime', 0, 0.02], ['nvidia-cublas', 0.02, 0.95]] as const
    for (const [name, from, to] of packages) {
      const info = await getJson<PyPiRelease & { info: { version: string } }>(`https://pypi.org/pypi/${name}/json`)
      if (!info.info.version.startsWith('13.')) throw new Error(`${name} on PyPI is version ${info.info.version}; Basalt needs CUDA 13.`)
      const wheel = info.urls.find((u) => u.filename.endsWith('win_amd64.whl'))
      if (!wheel) throw new Error(`${name} ${info.info.version} has no Windows wheel.`)
      const path = join(work, wheel.filename)
      await downloadVerified(wheel.url, path, wheel.digests.sha256, `${name} ${info.info.version}`, report, from, to)
      await extractZip(path, join(work, name))
    }
    report('Copying the DLLs into Basalt\'s bin folder', 0.97)
    let copied = 0
    for (const pkg of ['nvidia-cuda-runtime', 'nvidia-cublas']) {
      const binDir = join(work, pkg, 'nvidia', 'cu13', 'bin', 'x86_64')
      for (const dll of await readdir(binDir).catch(() => [] as string[])) {
        if (!wanted.some((w) => w.toLowerCase() === dll.toLowerCase())) continue
        await copyFile(join(binDir, dll), join(basaltDir, 'bin', dll))
        copied++
      }
    }
    if (copied < 2) throw new Error('The wheels did not contain cublas64_13.dll and cublasLt64_13.dll.')
    report(`CUDA libraries installed (${copied} DLLs in ${join(basaltDir, 'bin')})`, 1)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** The Microsoft Visual C++ runtime Basalt's binaries link against (msvcp140, vcruntime140_1). */
export async function vcRuntimePresent(): Promise<boolean> {
  const sys = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32')
  for (const dll of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140_atomic_wait.dll']) {
    if (!(await exists(join(sys, dll)))) return false
  }
  return true
}

/** Runs Microsoft's VC++ redistributable installer (Windows asks for admin rights once). */
export async function installVcRuntime(report: Report): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'basaltctl-vcredist-'))
  try {
    const exe = join(work, 'vc_redist.x64.exe')
    await downloadVerified('https://aka.ms/vs/17/release/vc_redist.x64.exe', exe, null, 'Visual C++ runtime', report, 0, 0.8)
    report('Installing the Visual C++ runtime (confirm the Windows prompt)', 0.85)
    const r = await run(exe, ['/install', '/passive', '/norestart'], { timeoutMs: 10 * 60_000 })
    // 1638: a newer version is already installed; 3010: installed, a restart completes it.
    if (r.code !== 0 && r.code !== 1638 && r.code !== 3010) throw new Error(`The Visual C++ installer ended with code ${r.code}.`)
    report(r.code === 3010 ? 'Visual C++ runtime installed; restart Windows to finish' : 'Visual C++ runtime installed', 1)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// ---- Model suggestions -----------------------------------------------------------------------------

/**
 * The models Basalt's own README lists (its "Models" table), so the suggestions follow Basalt's
 * releases. Without an installed Basalt, a short list from Basalt 0.7.3's README.
 */
export async function modelSuggestions(basaltDir: string | null): Promise<ModelSuggestion[]> {
  if (basaltDir) {
    try {
      const parsed = parseModelTable(await readFile(join(basaltDir, 'README.md'), 'utf8'))
      if (parsed.length) return parsed
    } catch {
      // fall through
    }
  }
  return [
    { name: 'Qwen4-35B-A3B', repo: 'jesdga/Qwen4-35B-A3B-Basalt', context: '1M', note: 'images, video' },
    { name: 'Qwen3.8-27B', repo: 'jesdga/Qwen3.8-27B-Basalt', context: '262K', note: 'images' },
    { name: 'Gemma 4', repo: 'jesdga/Gemma-4-Basalt', context: '262K', note: '' }
  ]
}

/** Rows of the README's model table: | [Name](...) | Context | Drafter | Images | [Hugging Face](https://huggingface.co/x/y) ... | */
export function parseModelTable(readme: string): ModelSuggestion[] {
  const out: ModelSuggestion[] = []
  for (const line of readme.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').map((c) => c.trim())
    const name = /^\[([^\]]+)\]/.exec(cells[1] ?? '')?.[1]
    const repo = /huggingface\.co\/([\w.-]+\/[\w.-]+)/.exec(cells[5] ?? '')?.[1]
    if (!name || !repo) continue
    const images = cells[4] ?? ''
    out.push({ name, repo, context: cells[2] ?? '', note: images && images !== 'no' ? `images${images !== 'yes' ? ` (${images})` : ''}` : '' })
  }
  return out
}
