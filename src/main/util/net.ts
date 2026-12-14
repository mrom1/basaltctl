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
