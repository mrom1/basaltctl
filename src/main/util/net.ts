import { createServer } from 'node:net'
import { run } from './exec'

/** The PID listening on a TCP port, from `netstat -ano` ("TCP 127.0.0.1:8090 0.0.0.0:0 LISTENING 1234"). */
export function parseNetstatListener(text: string, port: number): number | null {
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/)
    if (f[0] !== 'TCP' || f[3] !== 'LISTENING') continue
    if (f[1]?.endsWith(`:${port}`)) return Number(f[4]) || null
  }
  return null
}

export async function pidListeningOn(port: number): Promise<number | null> {
  const r = await run('netstat', ['-ano', '-p', 'TCP'], { timeoutMs: 15_000 })
  return r.code === 0 ? parseNetstatListener(r.stdout, port) : null
}

export interface ProcInfo {
  pid: number
  parentPid: number
  name: string
}

export async function processInfo(pid: number): Promise<ProcInfo | null> {
  const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}"; if ($p) { '{0}|{1}' -f $p.ParentProcessId, $p.Name }`
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 15_000 })
  const [parent, name] = r.stdout.trim().split('|')
  return name ? { pid, parentPid: Number(parent), name } : null
}

/** True when nothing listens on host:port. */
export function isPortFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, host)
  })
}

/** The next free port after `port` (up to 50 further), or null. */
export async function nextFreePort(port: number, host: string): Promise<number | null> {
  for (let p = port + 1; p <= Math.min(65535, port + 50); p++) {
    if (await isPortFree(p, host)) return p
  }
  return null
}

/** What listens on a port: the process and the one that started it, as far as Windows tells. */
export async function portOwner(port: number): Promise<{ pid: number | null; program: string | null; parent: string | null }> {
  const pid = await pidListeningOn(port).catch(() => null)
  if (!pid) return { pid: null, program: null, parent: null }
  const info = await processInfo(pid).catch(() => null)
  const parent = info ? await processInfo(info.parentPid).catch(() => null) : null
  return { pid, program: info?.name ?? null, parent: parent?.name ?? null }
}

export interface Health {
  service?: string
  loaded?: boolean
  loading?: boolean
  percent?: number | null
  model?: string
  max_context?: number
  api_key?: boolean
}

/** Basalt's /health, or null when nothing answers like Basalt. */
export async function fetchHealth(port: number, apiKey: string | null, timeoutMs = 1500): Promise<Health | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
    })
    const body = (await res.json()) as Health
    return body && body.service === 'basalt' ? body : null
  } catch {
    return null
  }
}
