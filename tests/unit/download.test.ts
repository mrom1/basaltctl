import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DownloadCancelled, parallelDownload, partialBytes, partPath } from '../../src/main/util/parallelDownload'
import { download } from '../../src/main/util/download'

// A small HTTP server that serves one blob with Range support, like Hugging Face's CDN (206).
const blob = randomBytes(1_000_003)
let server: Server
let url = ''
let requests = 0
let failNext = 0
let slowMs = 0
const ranges: [number, number][] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    requests++
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '')
    if (!m) {
      res.writeHead(200).end(blob)
      return
    }
    if (failNext > 0) {
      failNext--
      res.writeHead(503).end()
      return
    }
    const start = Number(m[1])
    const end = Number(m[2])
    ranges.push([start, end])
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${blob.length}`, 'Content-Length': end - start + 1 })
    const body = blob.subarray(start, end + 1)
    if (!slowMs) {
      res.end(body)
      return
    }
    // A slow line: the range arrives in 10 kB pieces, so a pause lands in the middle of one.
    let at = 0
    const tick = (): void => {
      if (res.destroyed) return
      const next = Math.min(at + 10_000, body.length)
      res.write(body.subarray(at, next))
      at = next
      if (at >= body.length) res.end()
      else setTimeout(tick, slowMs)
    }
    tick()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/blob`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))

const fetchFn = (u: string, init?: RequestInit): Promise<Response> => fetch(u, init)

describe('parallelDownload', () => {
  it('assembles the file from parallel ranges, byte for byte', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bd-dl-'))
    const dest = join(dir, 'x.basalt')
    const progress: number[] = []
    await parallelDownload(url, dest, blob.length, { fetchFn, chunkBytes: 100_000, connections: 4, onProgress: (p) => progress.push(p.done) })
    expect((await readFile(partPath(dest))).equals(blob)).toBe(true)
    expect(progress.at(-1)).toBe(blob.length)
    await rm(dir, { recursive: true, force: true })
  })

  it('retries a failed range', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bd-dl-'))
    const dest = join(dir, 'x.basalt')
    failNext = 2
    await parallelDownload(url, dest, blob.length, { fetchFn, chunkBytes: 400_000, connections: 1 })
    expect((await readFile(partPath(dest))).equals(blob)).toBe(true)
    await rm(dir, { recursive: true, force: true })
  }, 20_000)

  it('pauses in the middle of a range and resumes at the exact byte, fetching nothing twice', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bd-dl-'))
    const dest = join(dir, 'x.basalt')
    const abort = new AbortController()
    slowMs = 5
    const first = parallelDownload(url, dest, blob.length, {
      fetchFn, chunkBytes: 100_000, connections: 1, signal: abort.signal,
      // 350 kB is 3.5 ranges in: the pause cuts the fourth range in half.
      onProgress: (p) => { if (p.done >= 350_000) abort.abort() }
    })
    await expect(first).rejects.toBeInstanceOf(DownloadCancelled)
    slowMs = 0
    const have = await partialBytes(dest, url, blob.length)
    expect(have).toBeGreaterThanOrEqual(350_000)
    expect(have % 100_000).not.toBe(0)

    ranges.length = 0
    await parallelDownload(url, dest, blob.length, { fetchFn, chunkBytes: 100_000, connections: 3 })
    expect((await readFile(partPath(dest))).equals(blob)).toBe(true)
    // The second run asks for exactly the missing bytes, starting with the rest of the cut range.
    const asked = ranges.reduce((s, [a, b]) => s + (b - a + 1), 0)
    expect(asked).toBe(blob.length - have)
    expect(ranges.some(([a]) => a === have)).toBe(true)
    await rm(dir, { recursive: true, force: true })
  }, 20_000)

  it('starts over cleanly when the .part file was deleted but its record is left', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bd-dl-'))
    const dest = join(dir, 'x.basalt')
    const abort = new AbortController()
    slowMs = 5
    const first = parallelDownload(url, dest, blob.length, { fetchFn, chunkBytes: 100_000, connections: 1, signal: abort.signal, onProgress: (p) => { if (p.done >= 200_000) abort.abort() } })
    await expect(first).rejects.toBeInstanceOf(DownloadCancelled)
    slowMs = 0
    expect(await partialBytes(dest, url, blob.length)).toBeGreaterThan(0)
    await rm(partPath(dest))
    await parallelDownload(url, dest, blob.length, { fetchFn, chunkBytes: 100_000, connections: 2 })
    expect((await readFile(partPath(dest))).equals(blob)).toBe(true)
    await rm(dir, { recursive: true, force: true })
  }, 20_000)

  it('a pause ends a retry wait at once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bd-dl-'))
    const dest = join(dir, 'x.basalt')
    const abort = new AbortController()
    // Four failures in a row: the waits before retries grow to 1, 2, 4 and 8 seconds.
    failNext = 4
    const t0 = Date.now()
    const run = parallelDownload(url, dest, blob.length, { fetchFn, chunkBytes: 1_000_003, connections: 1, signal: abort.signal })
    setTimeout(() => abort.abort(), 1500)
    await expect(run).rejects.toBeInstanceOf(DownloadCancelled)
    expect(Date.now() - t0).toBeLessThan(2500)
    failNext = 0
    await rm(dir, { recursive: true, force: true })
  }, 20_000)
})

describe('download', () => {
  it('gives up on a connection that never delivers', async () => {
    const silent = createServer(() => {}) // accepts, then never answers
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
    const addr = silent.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const dir = await mkdtemp(join(tmpdir(), 'bd-stall-'))
    const t0 = Date.now()
    await expect(download(`http://127.0.0.1:${port}/x`, join(dir, 'x.bin'), () => {}, undefined, 200)).rejects.toThrow(/stalled/)
    expect(Date.now() - t0).toBeLessThan(5000)
    silent.close()
    await rm(dir, { recursive: true, force: true })
  }, 15_000)
})
