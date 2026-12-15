import { access, readFile, stat } from 'node:fs/promises'
import { freemem } from 'node:os'
import { delimiter, join } from 'node:path'
import type { CheckResult, GpuSample } from '@shared/ipc'
import type { Profile, Settings } from '@shared/settings'
import { inspectBasalt } from './basalt'
import { vcRuntimePresent } from './install'
import { run } from './util/exec'
import { isPortFree } from './util/net'

const GIB = 1024 ** 3
// basalt.exe links the CUDA runtime statically; what it loads is cuBLAS (checked from its imports and by
// running it with only these two DLLs and no CUDA on PATH). nvcuda.dll comes with the NVIDIA driver.
const CUDA_DLLS = ['cublas64_13.dll', 'cublasLt64_13.dll']
const FFMPEG_DLLS = ['avformat-63.dll', 'avformat-62.dll', 'avformat-61.dll', 'avformat-60.dll']

const result = (id: string, label: string, status: CheckResult['status'], detail: string, fix: string | null = null, fixLabel: string | null = null): CheckResult => ({ id, label, status, detail, fix, fixLabel })

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function pathDirs(): string[] {
  return (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)
}

/** The first folder (of dirs) that holds every one of names. */
async function findDirWith(dirs: string[], names: string[]): Promise<string | null> {
  for (const dir of dirs) {
    let all = true
    for (const name of names) {
      if (!(await exists(join(dir, name)))) {
        all = false
        break
      }
    }
    if (all) return dir
  }
  return null
}

/** `name==version` pins from a requirements file; comments and other lines are skipped. */
export function parseRequirements(text: string): { name: string; version: string }[] {
  const out: { name: string; version: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const m = /^([A-Za-z0-9._-]+)\s*==\s*([^\s;]+)/.exec(line)
    if (m?.[1] && m[2]) out.push({ name: m[1], version: m[2] })
  }
  return out
}

/** Driver branch from "617.42" → 617. */
export function driverMajor(version: string): number | null {
  const m = /^(\d+)\./.exec(version.trim())
  return m?.[1] ? Number(m[1]) : null
}

export interface CheckContext {
  settings: Settings
  profile: Profile | null
  gpu: GpuSample[]
  /** The port basaltctl's own server holds now, if any. */
  ownPort: number | null
}

export async function runChecks(ctx: CheckContext): Promise<CheckResult[]> {
  const { settings, profile } = ctx
  const dir = settings.basaltDir
  const out: CheckResult[] = []

  if (!dir) return [result('basalt', 'Basalt', 'fail', 'No Basalt folder chosen. Set it in Settings.')]

  // Basalt itself.
  const install = await inspectBasalt(dir)
  out.push(install.version ? result('basalt', 'Basalt', 'ok', `basalt.exe ${install.version}`) : result('basalt', 'Basalt', 'fail', install.error ?? 'basalt.exe did not run'))

  // GPU and driver.
  const smi = await run('nvidia-smi', ['--query-gpu=name,driver_version,compute_cap,memory.total', '--format=csv,noheader,nounits'], { timeoutMs: 15_000 })
  if (smi.spawnError || smi.code !== 0) {
    out.push(result('gpu', 'NVIDIA driver', 'fail', 'nvidia-smi did not run: no NVIDIA driver, or it is broken. Install the current driver from nvidia.com.', 'open-driver-page', 'NVIDIA drivers'))
  } else {
    for (const line of smi.stdout.trim().split(/\r?\n/)) {
      const [name = '', driver = '', cap = '', total = ''] = line.split(',').map((s) => s.trim())
      const major = driverMajor(driver)
      const blackwell = cap.startsWith('12.')
      const status = !blackwell || (major !== null && major < 580) ? 'fail' : 'ok'
      const problems = [!blackwell && `compute capability ${cap}; Basalt needs a Blackwell GPU (12.x)`, major !== null && major < 580 && 'Basalt needs an R580 driver or newer'].filter(Boolean)
      const oldDriver = major !== null && major < 580
      out.push(result('gpu', 'GPU and driver', status, `${name}, ${Math.round(Number(total) / 1024)} GB, driver ${driver}, compute ${cap}${problems.length ? ` — ${problems.join('; ')}` : ''}`, oldDriver ? 'open-driver-page' : null, oldDriver ? 'NVIDIA drivers' : null))
    }
  }

  // CUDA libraries: beside basalt.exe (where the setup puts them) or on PATH (the server inherits this PATH).
  const cudaDir = await findDirWith([join(dir, 'bin'), ...pathDirs()], CUDA_DLLS)
  if (cudaDir) {
    out.push(result('cuda', 'CUDA 13 libraries', 'ok', `${CUDA_DLLS.join(', ')} in ${cudaDir}`))
  } else {
    out.push(result('cuda', 'CUDA 13 libraries', 'fail', 'cublas64_13.dll / cublasLt64_13.dll not found. basaltctl can put them into Basalt\'s bin folder from NVIDIA\'s own packages (about 370 MB); the CUDA toolkit is not needed.', 'install-cuda', 'Install CUDA libraries'))
  }

  // The Microsoft C++ runtime Basalt's programs are built against.
  out.push((await vcRuntimePresent())
    ? result('vcredist', 'Visual C++ runtime', 'ok', 'Installed.')
    : result('vcredist', 'Visual C++ runtime', 'fail', 'msvcp140.dll / vcruntime140_1.dll are missing; Basalt cannot start without them.', 'install-vcredist', 'Install it'))

  // Python environment.
  out.push(await checkVenv(dir))

  // Port.
  if (profile) {
    if (ctx.ownPort === profile.port) {
      out.push(result('port', `Port ${profile.port}`, 'ok', "In use by basaltctl's running server."))
    } else {
      const free = await isPortFree(profile.port, profile.lan ? '0.0.0.0' : '127.0.0.1')
      out.push(free ? result('port', `Port ${profile.port}`, 'ok', 'Free.') : result('port', `Port ${profile.port}`, 'fail', 'Another program listens on it. Pick another port in the profile.'))
    }
  }

  // Model file.
  if (profile) {
    try {
      const s = await stat(profile.model)
      out.push(result('model', 'Model file', 'ok', `${profile.model} (${(s.size / GIB).toFixed(1)} GiB)`))
    } catch {
      out.push(result('model', 'Model file', 'fail', `Missing: ${profile.model}`))
    }
  }

  // VRAM and RAM.
  const card = ctx.gpu.find((g) => g.index === (profile?.gpu ?? 0)) ?? ctx.gpu[0]
  if (card) {
    const freeGib = (card.memTotalMib - card.memUsedMib) / 1024
    const ours = ctx.ownPort !== null
    const status = !ours && freeGib < 16 ? 'warn' : 'info'
    out.push(result('vram', 'Free VRAM', status, `${freeGib.toFixed(1)} of ${(card.memTotalMib / 1024).toFixed(1)} GiB free${ours ? ' (Basalt is running)' : ''}.${status === 'warn' ? ' Other programs hold VRAM: Basalt keeps fewer experts on the card and decodes slower.' : ''}`))
  }
  const freeRamGib = freemem() / GIB
  if (profile?.pleIo === 'ram' && freeRamGib < 26) {
    out.push(result('ram', 'Free RAM', 'warn', `${freeRamGib.toFixed(1)} GiB free. "N-gram table in RAM" locks the whole table (20.3 GiB for the Qwen4-35B-A3B Q8_0 pack); with too little RAM other programs get swapped out.`))
  } else {
    out.push(result('ram', 'Free RAM', 'info', `${freeRamGib.toFixed(1)} GiB free.`))
  }

  // FFmpeg (video input only).
  const ffmpeg = await findFfmpeg(dir)
  out.push(ffmpeg
    ? result('ffmpeg', 'FFmpeg (video input)', 'ok', ffmpeg)
    : result('ffmpeg', 'FFmpeg (video input)', 'info', 'Not found: video input is off. Images work without it.', 'install-ffmpeg', 'Download FFmpeg'))

  return out
}

async function checkVenv(dir: string): Promise<CheckResult> {
  const python = join(dir, '.venv', 'Scripts', 'python.exe')
  if (!(await exists(python))) {
    return result('venv', 'Python environment', 'fail', `No .venv in ${dir}. basalt serve needs Python 3.12+ with requirements.txt installed there. Without a Python on this PC, a portable one goes into ${dir}\\python (no installer, nothing on PATH).`, 'install-venv', 'Set up Python')
  }
  let pins: { name: string; version: string }[] = []
  try {
    pins = parseRequirements(await readFile(join(dir, 'requirements.txt'), 'utf8'))
  } catch {
    return result('venv', 'Python environment', 'warn', 'No requirements.txt to compare against.')
  }
  const script = `import importlib.metadata as m, json, sys\nout = {}\nfor n in sys.argv[1:]:\n    try: out[n] = m.version(n)\n    except Exception: out[n] = None\nprint(json.dumps(out))`
  const r = await run(python, ['-I', '-c', script, ...pins.map((p) => p.name)], { timeoutMs: 30_000 })
  if (r.code !== 0) return result('venv', 'Python environment', 'fail', `The .venv's Python did not run: ${r.stderr.trim() || r.spawnError}`, 'install-venv', 'Recreate .venv')
  const installed = JSON.parse(r.stdout) as Record<string, string | null>
  const wrong = pins.filter((p) => installed[p.name] !== p.version).map((p) => `${p.name} ${installed[p.name] ?? 'missing'} (needs ${p.version})`)
  return wrong.length
    ? result('venv', 'Python environment', 'fail', `Out of date: ${wrong.join(', ')}.`, 'install-venv', 'Install requirements')
    : result('venv', 'Python environment', 'ok', `${pins.length} packages match requirements.txt.`)
}

/** Basalt loads FFmpeg 6-9's shared DLLs from beside basalt.exe or PATH (never the current directory). */
async function findFfmpeg(dir: string): Promise<string | null> {
  for (const d of [join(dir, 'bin'), ...pathDirs()]) {
    for (const dll of FFMPEG_DLLS) if (await exists(join(d, dll))) return `${dll} in ${d}`
  }
  return null
}
