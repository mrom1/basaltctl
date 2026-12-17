import { spawn, type ChildProcess } from 'node:child_process'
import type { GpuProcess, GpuSample, RunningProgram } from '@shared/ipc'
import { lineSplitter, run } from './util/exec'

const QUERY = 'index,name,power.draw,memory.used,memory.total,utilization.gpu,temperature.gpu,power.limit,uuid'

function numOrNull(text: string | undefined): number | null {
  if (text === undefined) return null
  const v = Number(text.trim())
  return Number.isFinite(v) ? v : null // "[N/A]" and the like
}

/** One `nvidia-smi --format=csv,noheader,nounits` line of QUERY. */
export function parseSmiLine(line: string, t: number): GpuSample | null {
  const f = line.split(',').map((s) => s.trim())
  if (f.length < 7) return null
  const index = numOrNull(f[0])
  const memUsed = numOrNull(f[3])
  const memTotal = numOrNull(f[4])
  if (index === null || memUsed === null || memTotal === null) return null
  return {
    t, index, name: f[1] ?? '', powerW: numOrNull(f[2]), memUsedMib: memUsed, memTotalMib: memTotal, utilPct: numOrNull(f[5]), tempC: numOrNull(f[6]),
    limitW: numOrNull(f[7]), uuid: f[8] ?? ''
  }
}

/**
 * GPU readings once a second from one long-running `nvidia-smi -lms 1000`, rather than a
 * process per reading. Restarts it if it exits; stops trying when nvidia-smi is missing.
 */
export class GpuSampler {
  private child: ChildProcess | null = null
  private stopped = false
  private pending: GpuSample[] = []
  private flushTimer: NodeJS.Timeout | null = null
  latest: GpuSample[] = []

  constructor(private readonly onSamples: (samples: GpuSample[]) => void) {}

  start(): void {
    this.stopped = false
    const child = spawn('nvidia-smi', [`--query-gpu=${QUERY}`, '--format=csv,noheader,nounits', '-lms', '1000'], { windowsHide: true })
    this.child = child
    child.stdout?.on(
      'data',
      lineSplitter((line) => {
        const sample = parseSmiLine(line, Date.now())
        if (!sample) return
        this.pending.push(sample)
        // All cards of one reading arrive together; hand them on as one batch.
        this.flushTimer ??= setTimeout(() => this.flush(), 50)
      })
    )
    child.on('error', () => {
      this.stopped = true // nvidia-smi is not installed
    })
    child.on('exit', () => {
      this.child = null
      if (!this.stopped) setTimeout(() => !this.stopped && this.start(), 5000)
    })
  }

  stop(): void {
    this.stopped = true
    this.child?.kill()
  }

  private flush(): void {
    this.flushTimer = null
    if (!this.pending.length) return
    this.latest = this.pending
    this.pending = []
    this.onSamples(this.latest)
  }
}

/**
 * VRAM per process from Windows' "GPU Process Memory" performance counters (nvidia-smi reports
 * no per-process memory under WDDM). Some processes report impossible values (the NVIDIA Overlay
 * showed 101 GB on a 32 GB card), so anything above the card's size is dropped. The counter
 * names are English; a localized Windows names them differently and this returns nothing.
 */
export async function gpuProcesses(totalMib: number | null): Promise<GpuProcess[]> {
  const script =
    "$ErrorActionPreference='SilentlyContinue';" +
    "(Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage').CounterSamples | Where-Object { $_.CookedValue -gt 0 } | " +
    "ForEach-Object { if ($_.InstanceName -match '^pid_(\\d+)_') { $p = [int]$Matches[1]; $n = (Get-Process -Id $p).ProcessName; '{0}|{1}|{2}' -f $p, $n, [int64]$_.CookedValue } }"
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 20_000 })
  return parseGpuProcesses(r.stdout, totalMib)
}

/** Not offered for GPU handoff: Basalt and this app, and Windows' own background programs. */
export const NOT_PICKABLE = new Set([
  'basaltctl', 'electron', 'basalt', 'basalt-vision', 'python', 'pythonw', 'powershell', 'pwsh', 'conhost', 'cmd',
  'explorer', 'dwm', 'csrss', 'winlogon', 'applicationframehost', 'textinputhost', 'systemsettings', 'shellexperiencehost',
  'startmenuexperiencehost', 'searchhost', 'searchapp', 'lockapp', 'widgets', 'nvidia overlay', 'nvcontainer', 'nvidia app',
  'sihost', 'ctfmon', 'taskmgr', 'runtimebroker', 'gamebar', 'gamebarftserver', 'xboxgamebarwidgets'
])

/**
 * Programs the user may want Basalt to make room for: those with a window, and anything holding
 * 100 MB or more of VRAM. One row per executable, with its window title and VRAM, most VRAM first.
 */
export async function runningPrograms(totalMib: number | null): Promise<RunningProgram[]> {
  const script =
    "$ErrorActionPreference='SilentlyContinue'; $gpu = @{};" +
    "(Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage').CounterSamples | ForEach-Object { if ($_.InstanceName -match '^pid_(\\d+)_') { $gpu[[int]$Matches[1]] += $_.CookedValue } };" +
    "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -or $gpu[$_.Id] -gt 100MB } | " +
    "ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessName, $_.Id, [int64]$gpu[$_.Id], ($_.MainWindowTitle -replace '\\|', '/') }"
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 20_000 })
  return parseRunningPrograms(r.stdout, totalMib)
}

export function parseRunningPrograms(text: string, totalMib: number | null): RunningProgram[] {
  const byExe = new Map<string, RunningProgram>()
  for (const line of text.split(/\r?\n/)) {
    const [name = '', , bytesText = '0', ...titleParts] = line.trim().split('|')
    if (!name || NOT_PICKABLE.has(name.toLowerCase())) continue
    const mib = Number(bytesText) / 1048576
    const vram = Number.isFinite(mib) && (totalMib === null || mib <= totalMib) ? mib : 0
    const title = titleParts.join('|').trim()
    const exe = `${name}.exe`
    const cur = byExe.get(exe.toLowerCase()) ?? { exe, title: '', vramMib: 0 }
    cur.vramMib += vram
    if (!cur.title && title) cur.title = title
    byExe.set(exe.toLowerCase(), cur)
  }
  return [...byExe.values()]
    .map((p) => ({ ...p, vramMib: Math.round(p.vramMib) }))
    .sort((a, b) => b.vramMib - a.vramMib || a.exe.localeCompare(b.exe))
}

/** VRAM per program (executable name lowercased, with ".exe") from the per-process readings, without Basalt, this app and Windows' own. */
export function vramByProgram(procs: GpuProcess[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const p of procs) {
    const name = p.name.toLowerCase().replace(/\.exe$/, '')
    if (NOT_PICKABLE.has(name)) continue
    out.set(`${name}.exe`, (out.get(`${name}.exe`) ?? 0) + p.dedicatedMib)
  }
  return out
}

export function parseGpuProcesses(text: string, totalMib: number | null): GpuProcess[] {
  const byPid = new Map<number, GpuProcess>()
  for (const line of text.split(/\r?\n/)) {
    const [pidText, name, bytesText] = line.trim().split('|')
    const pid = Number(pidText)
    const bytes = Number(bytesText)
    if (!Number.isInteger(pid) || !Number.isFinite(bytes)) continue
    const entry = byPid.get(pid) ?? { pid, name: name || `pid ${pid}`, dedicatedMib: 0 }
    entry.dedicatedMib += bytes / 1048576
    byPid.set(pid, entry)
  }
  return [...byPid.values()]
    .filter((p) => p.dedicatedMib >= 1 && (totalMib === null || p.dedicatedMib <= totalMib))
    .map((p) => ({ ...p, dedicatedMib: Math.round(p.dedicatedMib) }))
    .sort((a, b) => b.dedicatedMib - a.dedicatedMib)
}
