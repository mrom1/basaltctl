import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lineSplitter, run, type ExecResult } from './util/exec'

// CPU power comes from basaltctl-sensors, a Windows service (sensors/basaltctl-sensors.cs): only an administrator may
// read the CPU's energy registers, so the service does and passes the watts on over a named pipe, one JSON line a
// second. basaltctl stays a normal program; installing the service asks for administrator rights once.

export const SENSOR_PIPE = '\\\\.\\pipe\\basaltctl-sensors'
export const SENSOR_SERVICE = 'basaltctl-sensors'
/** The service version this basaltctl ships; an installed older one is offered an update. */
export const SENSOR_VERSION = '1.0.0'

export interface CpuReading {
  /** Epoch ms of the reading. */
  t: number
  /** The service's own version. */
  version: string
  vendor: 'amd' | 'intel' | null
  /** CPU package power, W; null with an error. */
  packageW: number | null
  /** Memory power where the CPU reports it (some Intel), W. */
  dramW: number | null
  /** Why there is no reading (PawnIO missing, an unsupported CPU); null when there is one. */
  error: string | null
}

const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/** One line of the service's output; null for anything that is not one. */
export function parseReading(line: string): CpuReading | null {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
  if (!j || j.v !== 1 || typeof j.t !== 'number') return null
  return {
    t: j.t,
    version: typeof j.version === 'string' ? j.version : '',
    vendor: j.vendor === 'amd' || j.vendor === 'intel' ? j.vendor : null,
    packageW: finiteOrNull(j.packageW),
    dramW: finiteOrNull(j.dramW),
    error: typeof j.error === 'string' ? j.error : null
  }
}

/** How old a reading may be and still count as now (the service writes one a second). */
const FRESH_MS = 3000

/**
 * Keeps a connection to the service's pipe and hands each reading on. While the service is missing or stopped it
 * tries again now and then; that costs one failed pipe open.
 */
export class CpuSensorClient {
  private socket: Socket | null = null
  private timer: NodeJS.Timeout | null = null
  private stopped = true
  private last: CpuReading | null = null
  private receivedAt = 0

  constructor(
    private readonly onReading: (reading: CpuReading) => void,
    private readonly deps: { connect?: (path: string) => Socket; now?: () => number; retryMs?: number } = {}
  ) {}

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.open()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.socket?.destroy()
    this.socket = null
  }

  /** Reconnect at once, after the service was just installed. */
  retryNow(): void {
    if (this.stopped || this.socket) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.open()
  }

  /** The newest reading while it is fresh; null when the service is not there or has gone quiet. */
  latest(): CpuReading | null {
    const now = (this.deps.now ?? Date.now)()
    return this.last && now - this.receivedAt <= FRESH_MS ? this.last : null
  }

  get connected(): boolean {
    return this.socket !== null
  }

  private open(): void {
    const socket = (this.deps.connect ?? connect)(SENSOR_PIPE)
    this.socket = socket
    socket.on(
      'data',
      lineSplitter((line) => {
        const r = parseReading(line)
        if (!r) return
        this.last = r
        this.receivedAt = (this.deps.now ?? Date.now)()
        this.onReading(r)
      })
    )
    socket.on('error', () => {
      // ENOENT: the service is not installed or not running. 'close' follows and schedules the retry.
    })
    socket.on('close', () => {
      if (this.socket === socket) this.socket = null
      if (this.stopped) return
      this.timer = setTimeout(() => {
        this.timer = null
        if (!this.stopped && !this.socket) this.open()
      }, this.deps.retryMs ?? 15_000)
    })
  }
}

export interface ServiceStatus {
  installed: boolean
  running: boolean
}

/** Parses `sc query basaltctl-sensors`; the service missing is exit 1060. */
export function parseScQuery(result: Pick<ExecResult, 'code' | 'stdout'>): ServiceStatus {
  if (result.code !== 0) return { installed: false, running: false }
  return { installed: true, running: /STATE\s*:\s*4\s+RUNNING/.test(result.stdout) }
}

export async function serviceStatus(): Promise<ServiceStatus> {
  return parseScQuery(await run('sc.exe', ['query', SENSOR_SERVICE], { timeoutMs: 10_000 }))
}

export interface ElevatedResult {
  ok: boolean
  /** The user said no at the Windows prompt. */
  cancelled: boolean
  error: string | null
}

/** A string as a PowerShell single-quoted literal. */
const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`

/**
 * The PowerShell that starts `exe` with administrator rights and waits for it. Windows shows its prompt; a "No" there
 * is error 1223, reported as exit 1223. Arguments are paths without quotes, each passed quoted.
 */
export function elevateScript(exe: string, args: string[]): string {
  const argList = args.map((a) => `'"' + ${psQuote(a)} + '"'`).join(', ')
  return [
    '$ErrorActionPreference = "Stop"',
    'try {',
    `  $p = Start-Process -FilePath ${psQuote(exe)} -ArgumentList @(${argList}) -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
    '  exit $p.ExitCode',
    '} catch {',
    '  if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 }',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  exit 1',
    '}'
  ].join('\n')
}

/** A script for PowerShell's -EncodedCommand. */
export const encodePs = (script: string): string => Buffer.from(script, 'utf16le').toString('base64')

/**
 * Runs the sensor exe's install or uninstall with administrator rights. The elevated process cannot hand back its
 * output, so it writes a one-line JSON result to a temporary file, read here.
 */
export async function runSensorSetup(
  sensorsDir: string,
  action: 'install' | 'uninstall',
  exec: (file: string, args: string[], opts: { timeoutMs: number }) => Promise<ExecResult> = run
): Promise<ElevatedResult> {
  const exe = join(sensorsDir, 'basaltctl-sensors.exe')
  if (!existsSync(exe)) return { ok: false, cancelled: false, error: `The sensor program is missing: ${exe}` }
  const resultFile = join(tmpdir(), `basaltctl-sensors-${randomUUID()}.json`)
  const args = action === 'install' ? ['install', join(sensorsDir, 'PawnIO_setup.exe'), resultFile] : ['uninstall', resultFile]
  try {
    const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(elevateScript(exe, args))], { timeoutMs: 5 * 60_000 })
    if (r.code === 1223) return { ok: false, cancelled: true, error: null }
    let written: { ok?: boolean; error?: string | null } | null = null
    try {
      written = JSON.parse(await readFile(resultFile, 'utf8')) as { ok?: boolean; error?: string | null }
    } catch {
      // no result: the program did not get that far
    }
    if (written?.ok) return { ok: true, cancelled: false, error: null }
    const error = written?.error ?? (r.stderr.trim() || r.spawnError || `The sensor ${action} ended with code ${r.code}`)
    return { ok: false, cancelled: false, error }
  } finally {
    await rm(resultFile, { force: true })
  }
}
