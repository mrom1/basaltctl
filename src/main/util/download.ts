import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { run } from './exec'

export const USER_AGENT = 'basaltctl'

/** Downloads url to path (via path.part, so a cut download never looks complete). */
export async function download(
  url: string,
  path: string,
  onProgress: (received: number, total: number | null) => void,
  signal?: AbortSignal,
  /** Abort when no byte arrives for this long; a hung connection would otherwise hang the task for good. */
  stallMs = 90_000
): Promise<void> {
  const ctrl = new AbortController()
  signal?.addEventListener('abort', () => ctrl.abort(), { once: true })
  let stall = setTimeout(() => ctrl.abort(), stallMs)
  const reset = (): void => {
    clearTimeout(stall)
    stall = setTimeout(() => ctrl.abort(), stallMs)
  }
  await mkdir(dirname(path), { recursive: true })
  const part = `${path}.part`
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: ctrl.signal })
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status} for ${url}`)
    const total = Number(res.headers.get('content-length')) || null
    let received = 0
    let last = 0
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length
        reset()
        const now = Date.now()
        if (now - last > 250) {
          last = now
          onProgress(received, total)
        }
        cb(null, chunk)
      }
    })
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), counter, createWriteStream(part))
    onProgress(received, total)
    await rename(part, path)
  } catch (error) {
    await rm(part, { force: true })
    if (ctrl.signal.aborted && !signal?.aborted) throw new Error(`Download stalled: no data for ${Math.round(stallMs / 1000)} s. Try again.`)
    throw error
  } finally {
    clearTimeout(stall)
  }
}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * Downloads url to path and checks it against a published SHA-256 (null: nothing published).
 * Progress goes to report, scaled into [from, to] of the caller's task.
 */
export async function downloadVerified(
  url: string,
  path: string,
  sha256: string | null,
  label: string,
  report: (message: string, fraction?: number | null) => void,
  from = 0,
  to = 1
): Promise<void> {
  const MB = 1048576
  await download(url, path, (got, total) =>
    report(`Downloading ${label}: ${(got / MB).toFixed(0)}${total ? ` of ${(total / MB).toFixed(0)}` : ''} MB`, total ? from + (got / total) * (to - from) : null)
  )
  if (sha256 && (await sha256Of(path)) !== sha256.toLowerCase()) {
    await rm(path, { force: true })
    throw new Error(`${label} does not match its published checksum; it was deleted. Try again.`)
  }
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`)
  return (await res.json()) as T
}

/**
 * Extracts a zip with Windows' own tar (bsdtar, which reads zip). Named by full path: the `tar`
 * first on PATH can be Git's GNU tar, which cannot read zips or "C:" paths.
 */
export async function extractZip(zip: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true })
  const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe')
  const r = await run(tar, ['-xf', zip, '-C', dest], { timeoutMs: 10 * 60_000 })
  if (r.spawnError) throw new Error(`Could not run ${tar}: ${r.spawnError}`)
  if (r.code !== 0) throw new Error(`Extracting ${zip} failed: ${r.stderr.trim() || `exit code ${r.code}`}`)
}
