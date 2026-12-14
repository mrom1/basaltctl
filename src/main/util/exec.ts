import { execFile, spawn } from 'node:child_process'

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  /** Set when the program could not be started at all (ENOENT and the like). */
  spawnError: string | null
}

/** Runs a program with an argv array (never a shell) and collects its output. */
export function run(file: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 30_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: opts.env },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'string') {
          resolve({ code: null, stdout: String(stdout), stderr: String(stderr), spawnError: error.message })
          return
        }
        const code = error ? ((error as { code?: number }).code ?? 1) : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr), spawnError: null })
      }
    )
  })
}

/** Runs a program and hands each output line to onLine as it arrives. */
export function runStreaming(
  file: string,
  args: string[],
  onLine: (line: string) => void,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, windowsHide: true })
    const split = lineSplitter(onLine)
    child.stdout.on('data', split)
    child.stderr.on('data', split)
    child.on('error', reject)
    child.on('close', (code) => resolve(code))
    opts.signal?.addEventListener('abort', () => killTree(child.pid))
  })
}

/** Splits a byte stream into lines, holding a partial last line until it completes. */
export function lineSplitter(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let rest = ''
  return (chunk) => {
    const text = rest + chunk.toString()
    const parts = text.split(/\r?\n/)
    rest = parts.pop() ?? ''
    for (const part of parts) if (part.trim() !== '') onLine(part.replace(/\r/g, ''))
  }
}

/** Ends a process and everything it started (basalt serve starts Python, which starts the engine). */
export function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return Promise.resolve()
  return new Promise((resolve) => {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    killer.on('exit', () => resolve())
    killer.on('error', () => resolve())
  })
}
