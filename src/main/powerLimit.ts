import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GpuPowerInfo, GpuSample, PowerAlert, PowerLimitResult } from '@shared/ipc'
import { elevateScript, encodePs } from './cpuSensor'
import { run, type ExecResult } from './util/exec'

// GPU power limits go through nvidia-smi, which comes with the NVIDIA driver (System32, from the driver store), not with
// the CUDA toolkit. The driver knows each card's allowed range, so nothing here lists cards. Setting a limit needs
// administrator rights, and Windows drops it at the next start or driver reload: a scheduled task running as SYSTEM
// sets it again at every start and sign-in. Changing it asks Windows once each time.

export const POWER_TASK = 'basaltctl GPU power limit'

const LIMIT_QUERY = 'index,uuid,name,power.limit,power.default_limit,power.min_limit,power.max_limit'

const num = (text: string | undefined): number | null => {
  const v = Number((text ?? '').trim())
  return text !== undefined && text.trim() !== '' && Number.isFinite(v) ? v : null // "[N/A]", "[Not Supported]"
}

/** One `nvidia-smi --format=csv,noheader,nounits` line of LIMIT_QUERY. */
export function parseLimitLine(line: string): GpuPowerInfo | null {
  const f = line.split(',').map((s) => s.trim())
  const index = num(f[0])
  if (f.length < 7 || index === null || !f[1]) return null
  const [limitW, defaultW, minW, maxW] = [num(f[3]), num(f[4]), num(f[5]), num(f[6])]
  const adjustable = limitW !== null && minW !== null && maxW !== null && maxW > minW
  return { index, uuid: f[1], name: f[2] ?? '', limitW, defaultW, minW, maxW, adjustable }
}

/** Each card's power limit and the range the driver allows; empty without nvidia-smi. */
export async function readPowerLimits(exec: typeof run = run): Promise<GpuPowerInfo[]> {
  const r = await exec('nvidia-smi', [`--query-gpu=${LIMIT_QUERY}`, '--format=csv,noheader,nounits'], { timeoutMs: 15_000 })
  if (r.code !== 0) return []
  return r.stdout.split(/\r?\n/).map(parseLimitLine).filter((g): g is GpuPowerInfo => g !== null)
}

/** The nvidia-smi a SYSTEM task may run: the driver's, in System32, never one found on a user-writable PATH. */
export function systemSmi(systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows'): string | null {
  const path = join(systemRoot, 'System32', 'nvidia-smi.exe')
  return existsSync(path) ? path : null
}

const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`
const UUID = /^GPU-[0-9a-fA-F-]+$/

/**
 * The PowerShell, run with administrator rights, that sets each card's limit and then registers the startup task
 * for the ones kept (or removes it when none are). `set` holds every card to change now, `keep` the limits the task
 * holds afterwards. It writes {ok, error} as JSON to `resultFile`.
 */
export function limitScript(smi: string, set: { uuid: string; watts: number }[], keep: { uuid: string; watts: number }[], resultFile: string): string {
  for (const g of [...set, ...keep]) {
    if (!UUID.test(g.uuid) || !Number.isFinite(g.watts) || g.watts <= 0) throw new Error(`Not a valid limit: ${g.uuid} ${g.watts} W`)
  }
  const w = (v: number): string => String(Math.round(v * 100) / 100)
  const lines = [
    '$ErrorActionPreference = "Stop"',
    `$result = ${psQuote(resultFile)}`,
    'function Done($err) { [IO.File]::WriteAllText($result, (ConvertTo-Json @{ ok = (-not $err); error = $err } -Compress)) }',
    'try {',
    `  $smi = ${psQuote(smi)}`,
    ...set.flatMap((g) => [
      `  $out = & $smi -i ${psQuote(g.uuid)} -pl ${w(g.watts)} 2>&1 | Out-String`,
      `  if ($LASTEXITCODE -ne 0) { throw ("nvidia-smi could not set ${w(g.watts)} W: " + $out.Trim()) }`
    ])
  ]
  if (keep.length) {
    lines.push(
      `  $actions = @(${keep.map((g) => `(New-ScheduledTaskAction -Execute $smi -Argument ${psQuote(`-i ${g.uuid} -pl ${w(g.watts)}`)})`).join(', ')})`,
      // At the start the driver may still be loading; sign-in catches a driver reloaded since.
      '  $boot = New-ScheduledTaskTrigger -AtStartup',
      "  $boot.Delay = 'PT30S'",
      '  $triggers = @($boot, (New-ScheduledTaskTrigger -AtLogOn))',
      "  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest",
      '  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2)',
      `  Register-ScheduledTask -TaskName ${psQuote(POWER_TASK)} -Action $actions -Trigger $triggers -Principal $principal -Settings $settings -Description 'Sets the GPU power limits chosen in basaltctl again after Windows starts.' -Force | Out-Null`
    )
  } else {
    lines.push(`  Unregister-ScheduledTask -TaskName ${psQuote(POWER_TASK)} -Confirm:$false -ErrorAction SilentlyContinue`)
  }
  lines.push('  Done $null', '} catch {', '  Done $_.Exception.Message', '  exit 1', '}')
  return lines.join('\n')
}

/** Runs limitScript with administrator rights; Windows shows its prompt. */
export async function runLimitScript(
  smi: string,
  set: { uuid: string; watts: number }[],
  keep: { uuid: string; watts: number }[],
  exec: (file: string, args: string[], opts: { timeoutMs: number }) => Promise<ExecResult> = run
): Promise<PowerLimitResult> {
  const resultFile = join(tmpdir(), `basaltctl-power-${randomUUID()}.json`)
  const inner = encodePs(limitScript(smi, set, keep, resultFile))
  const outer = elevateScript('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', inner])
  try {
    const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(outer)], { timeoutMs: 2 * 60_000 })
    if (r.code === 1223) return { ok: false, cancelled: true, error: null }
    let written: { ok?: boolean; error?: string | null } | null = null
    try {
      written = JSON.parse((await readFile(resultFile, 'utf8')).replace(/^\uFEFF/, '')) as { ok?: boolean; error?: string | null }
    } catch {
      // no result: the script did not get that far
    }
    if (written?.ok) return { ok: true, cancelled: false, error: null }
    return { ok: false, cancelled: false, error: written?.error ?? (r.stderr.trim() || r.spawnError || `Setting the power limit ended with code ${r.code}`) }
  } finally {
    await rm(resultFile, { force: true })
  }
}

// ---- Watchdog -----------------------------------------------------------------------------------

/**
 * How far over its limit a card may go before it counts: nvidia-smi's readings are accurate to ±5 W and the
 * driver's limiter lets short peaks through, so a 400 W card at 405 W is normal. At least 15 W, or 5 %.
 */
export const overMargin = (targetW: number): number => Math.max(15, targetW * 0.05)
/** The limit the driver reports may be rounded to its own steps (400 W can read 402.5 W). */
const LIMIT_TOLERANCE_W = 5
/** Over: the average of this long above the limit and margin. */
const OVER_WINDOW_MS = 15_000
/**
 * Not in place: the limit differs for this long. Long enough for the startup task to run after a Windows start
 * (30 s after the start), so basaltctl starting with Windows does not warn before it.
 */
const RESET_WINDOW_MS = 60_000
/** The same warning for the same card notifies again only after this long. */
const RENOTIFY_MS = 30 * 60_000

interface Point { t: number; drawW: number | null; limitW: number | null }

export interface PowerWatchDeps {
  /** The limits set through basaltctl, card uuid to W. */
  targets: () => Record<string, number>
  enabled: () => boolean
  onChange: (alerts: PowerAlert[]) => void
  notify: (title: string, body: string) => void
}

/** Watches the once-a-second GPU readings against the limits set through basaltctl. */
export class PowerWatch {
  private points = new Map<string, Point[]>()
  private current = new Map<string, PowerAlert>()
  private notified = new Map<string, number>()
  private lastTarget = new Map<string, number>()

  constructor(private readonly deps: PowerWatchDeps) {}

  alerts(): PowerAlert[] {
    return [...this.current.values()]
  }

  onSamples(samples: GpuSample[]): void {
    const targets = this.deps.enabled() ? this.deps.targets() : {}
    const next = new Map<string, PowerAlert>()
    for (const s of samples) {
      const target = s.uuid ? targets[s.uuid] : undefined
      if (target === undefined) {
        this.points.delete(s.uuid)
        this.lastTarget.delete(s.uuid)
        continue
      }
      // A new limit starts a new watch: the readings before it were measured against the old one.
      if (this.lastTarget.get(s.uuid) !== target) this.points.delete(s.uuid)
      this.lastTarget.set(s.uuid, target)
      const list = (this.points.get(s.uuid) ?? []).filter((p) => s.t - p.t < RESET_WINDOW_MS + 5000)
      list.push({ t: s.t, drawW: s.powerW, limitW: s.limitW })
      this.points.set(s.uuid, list)
      const alert = this.judge(s, target, list, this.current.get(s.uuid) ?? null)
      if (alert) next.set(s.uuid, alert)
    }
    const key = (m: Map<string, PowerAlert>): string => [...m.values()].map((a) => `${a.uuid}:${a.kind}`).sort().join()
    if (key(next) === key(this.current)) return
    for (const a of next.values()) {
      if (this.current.get(a.uuid)?.kind !== a.kind) this.announce(a)
    }
    this.current = next
    this.deps.onChange(this.alerts())
  }

  private judge(s: GpuSample, target: number, list: Point[], was: PowerAlert | null): PowerAlert | null {
    const base = { uuid: s.uuid, index: s.index, name: s.name, targetW: target }
    const within = (ms: number): Point[] => list.filter((p) => s.t - p.t < ms)
    // Enough readings to cover the span (the sampler gives one a second; a gap after a restart does not count).
    const covered = (points: Point[], ms: number): boolean => points.length >= (ms / 1000) * 0.8 && s.t - points[0]!.t >= ms - 2000

    const off = (p: Point): boolean => p.limitW !== null && Math.abs(p.limitW - target) > LIMIT_TOLERANCE_W
    const recent = within(RESET_WINDOW_MS)
    if (was?.kind === 'reset' ? off(recent[recent.length - 1]!) : covered(recent, RESET_WINDOW_MS) && recent.every(off)) {
      return { ...base, kind: 'reset', limitW: s.limitW, drawW: null, since: was?.kind === 'reset' ? was.since : s.t }
    }

    const draws = within(OVER_WINDOW_MS).map((p) => p.drawW).filter((d): d is number => d !== null)
    if (!covered(within(OVER_WINDOW_MS), OVER_WINDOW_MS) || draws.length === 0) return was?.kind === 'over' ? was : null
    const mean = draws.reduce((a, b) => a + b, 0) / draws.length
    const margin = overMargin(target)
    // Raised above the margin; cleared once back within half of it.
    const over = was?.kind === 'over' ? mean > target + margin / 2 : mean > target + margin
    if (!over) return null
    return { ...base, kind: 'over', limitW: s.limitW, drawW: Math.round(Math.max(mean, was?.drawW ?? 0)), since: was?.kind === 'over' ? was.since : s.t }
  }

  private announce(a: PowerAlert): void {
    const id = `${a.uuid}:${a.kind}`
    const last = this.notified.get(id)
    const now = a.since
    if (last !== undefined && now - last < RENOTIFY_MS) return
    this.notified.set(id, now)
    const card = a.name || `GPU ${a.index}`
    if (a.kind === 'over') {
      this.deps.notify('GPU over its power limit', `${card} drew ${a.drawW} W on average for ${OVER_WINDOW_MS / 1000} s; its limit is ${a.targetW} W.`)
    } else {
      this.deps.notify(
        'GPU power limit not in place',
        `${card} is limited to ${a.limitW ?? '?'} W, not the ${a.targetW} W set in basaltctl. A driver update or another program may have changed it; set it again on the Energy page.`
      )
    }
  }
}
