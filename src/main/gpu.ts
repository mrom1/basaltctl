import { spawn, type ChildProcess } from 'node:child_process'
import type { GpuProcess, GpuSample } from '@shared/ipc'
import { lineSplitter, run } from './util/exec'

const QUERY = 'index,name,power.draw,memory.used,memory.total,utilization.gpu,temperature.gpu'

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
  return { t, index, name: f[1] ?? '', powerW: numOrNull(f[2]), memUsedMib: memUsed, memTotalMib: memTotal, utilPct: numOrNull(f[5]), tempC: numOrNull(f[6]) }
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
