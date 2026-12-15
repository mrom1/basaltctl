import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Fetch } from '../hf'

export const CHUNK_BYTES = 64 * 1024 * 1024
const RETRIES = 5

export interface DownloadProgress {
  done: number
  total: number
  /** Bytes per second over the last few seconds. */
  rate: number
}

interface PartState {
  url: string
  size: number
  chunk: number
  /** Indices of finished chunks. */
  done: number[]
  /** Bytes written from the start of chunks that were cut off, so a resume continues there. */
  progress?: Record<string, number>
}

export class DownloadCancelled extends Error {
  constructor() {
    super('Download paused. Start it again to resume where it stopped.')
  }
}

export const partPath = (dest: string): string => `${dest}.part`
const statePath = (dest: string): string => `${dest}.part.json`

/** Bytes already downloaded for dest (from a paused or broken download of the same url and size). */
export async function partialBytes(dest: string, url: string, size: number): Promise<number> {
  const s = await readState(dest)
  if (!s || s.url !== url || s.size !== size) return 0
  const partial = Object.values(s.progress ?? {}).reduce((sum, n) => sum + n, 0)
  return s.done.reduce((sum, i) => sum + chunkLength(i, s.chunk, size), 0) + partial
}

async function readState(dest: string): Promise<PartState | null> {
  try {
    return JSON.parse(await readFile(statePath(dest), 'utf8')) as PartState
  } catch {
    return null
  }
}

const chunkLength = (i: number, chunk: number, size: number): number => Math.min(chunk, size - i * chunk)

/**
 * Downloads url (size bytes) to `dest.part` over several connections at once, each fetching 64 MiB
 * ranges. Finished ranges, and how far unfinished ones got, are recorded in `dest.part.json` every
 * two seconds, so a paused, cut or crashed download continues where it stopped (after a crash, at
 * most the last two seconds are fetched again). The caller verifies the result and renames it.
 */
export async function parallelDownload(
  url: string,
  dest: string,
  size: number,
  opts: { fetchFn: Fetch; connections?: number; chunkBytes?: number; headers?: Record<string, string>; signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void }
): Promise<void> {
  const chunk = opts.chunkBytes ?? CHUNK_BYTES
  const connections = opts.connections ?? 8
  await mkdir(dirname(dest), { recursive: true })

  let state = await readState(dest)
  // A record without its .part file (deleted by hand) cannot be resumed: start over.
  const partThere = await stat(partPath(dest)).then((s) => s.size === size, () => false)
  if (!state || state.url !== url || state.size !== size || state.chunk !== chunk || !partThere) {
    state = { url, size, chunk, done: [] }
    const fresh = await open(partPath(dest), 'w')
    await fresh.truncate(size)
    await fresh.close()
  }
  const done = new Set(state.done)
  const progress = new Map(Object.entries(state.progress ?? {}).map(([k, v]) => [Number(k), v]))
  const count = Math.ceil(size / chunk)
  // Cut-off chunks first, so their bytes on disk become useful soonest.
  const queue = Array.from({ length: count }, (_, i) => i)
    .filter((i) => !done.has(i))
    .sort((a, b) => Number(progress.has(b)) - Number(progress.has(a)))

  let bytes = [...done].reduce((s, i) => s + chunkLength(i, chunk, size), 0) + [...progress.values()].reduce((s, n) => s + n, 0)
  const samples: { t: number; bytes: number }[] = [{ t: Date.now(), bytes }]
  let lastReport = 0
  const report = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastReport < 300) return
    lastReport = now
    samples.push({ t: now, bytes })
    while (samples.length > 2 && now - (samples[0]?.t ?? now) > 5000) samples.shift()
    const first = samples[0] ?? { t: now, bytes }
    const rate = now > first.t ? ((bytes - first.bytes) / (now - first.t)) * 1000 : 0
    opts.onProgress?.({ done: bytes, total: size, rate })
  }

  let saveTimer: NodeJS.Timeout | null = null
  // Progress is recorded only after the bytes were written, so the record never claims more than
  // the file holds. Saves run one after another and replace the record whole (write, then rename):
  // two writes at once could leave broken JSON, and a lost record restarts the download from zero.
  let saving: Promise<void> = Promise.resolve()
  const saveState = (): Promise<void> => {
    saving = saving.then(async () => {
      const record: PartState = { url, size, chunk, done: [...done], progress: Object.fromEntries([...progress].filter(([, n]) => n > 0)) }
      const tmp = `${statePath(dest)}.tmp`
      await writeFile(tmp, JSON.stringify(record), 'utf8')
      await rename(tmp, statePath(dest))
    }).catch(() => {})
    return saving
  }
  const scheduleSave = (): void => {
    saveTimer ??= setTimeout(() => {
      saveTimer = null
      void saveState()
    }, 2000)
  }

  // One failed range stops the others too; the user's pause arrives through the same signal.
  const stop = new AbortController()
  const onUserAbort = (): void => stop.abort()
  opts.signal?.addEventListener('abort', onUserAbort)

  const file = await open(partPath(dest), 'r+')
  const fetchChunk = async (i: number): Promise<void> => {
    const start = i * chunk
    const length = chunkLength(i, chunk, size)
    for (let attempt = 0; ; attempt++) {
      // Continue a cut-off chunk where its written bytes end.
      let got = progress.get(i) ?? 0
      try {
        const res = await opts.fetchFn(url, { headers: { ...opts.headers, Range: `bytes=${start + got}-${start + length - 1}` }, signal: stop.signal })
        if (res.status !== 206 || !res.body) throw new Error(`HTTP ${res.status} for a range request`)
        for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (got + piece.length > length) throw new Error('the server sent more than the range asked for')
          await file.write(piece, 0, piece.length, start + got)
          got += piece.length
          bytes += piece.length
          progress.set(i, got)
          scheduleSave()
          report()
        }
        if (got !== length) throw new Error(`range ended after ${got} of ${length} bytes`)
        progress.delete(i)
        done.add(i)
        scheduleSave()
        return
      } catch (error) {
        // What was written stays and is recorded; a retry or a resume continues after it.
        if (stop.signal.aborted) throw new DownloadCancelled()
        if (attempt + 1 >= RETRIES) throw new Error(`Download failed: ${(error as Error).message}. Start it again to resume.`)
        // Waits before the next try, but a pause ends the wait at once.
        await new Promise<void>((r) => {
          const t = setTimeout(done, 1000 * 2 ** attempt)
          function done(): void {
            clearTimeout(t)
            stop.signal.removeEventListener('abort', done)
            r()
          }
          stop.signal.addEventListener('abort', done)
        })
        if (stop.signal.aborted) throw new DownloadCancelled()
      }
    }
  }

  const worker = async (): Promise<void> => {
    try {
      for (let i = queue.shift(); i !== undefined && !stop.signal.aborted; i = queue.shift()) await fetchChunk(i)
    } catch (error) {
      stop.abort()
      throw error
    }
  }
  // Every connection settles before the file closes, so none writes to a closed handle.
  const results = await Promise.allSettled(Array.from({ length: Math.min(connections, Math.max(queue.length, 1)) }, worker))
  opts.signal?.removeEventListener('abort', onUserAbort)
  if (saveTimer) clearTimeout(saveTimer)
  await file.close()
  await saveState()

  const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => r.reason as Error)
  // A real error first; the others are the connections it stopped.
  const failure = failures.find((e) => !(e instanceof DownloadCancelled)) ?? failures[0]
  if (failure) throw failure
  if (done.size !== count) throw new DownloadCancelled()
  report(true)
}

/** Removes a download's partial file and its progress record. */
export async function discardPartial(dest: string): Promise<void> {
  await rm(partPath(dest), { force: true })
  await rm(statePath(dest), { force: true })
  await rm(`${statePath(dest)}.tmp`, { force: true })
}
