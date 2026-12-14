import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, rename, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { DownloadRequest, PackInfo, RemoteCheck, VerifyResult } from '@shared/ipc'
import type { Profile } from '@shared/settings'
import type { Report } from './fixes'
import { fileUrl, type Fetch } from './hf'
import { LEGACY_BASALT_ITEMS } from './legacy'
import { getJson, USER_AGENT } from './util/download'
import { discardPartial, parallelDownload, partPath } from './util/parallelDownload'

const SKIP = new Set(['.venv', 'node_modules', '.git', '.cache', 'serve', 'bin', 'docs', 'tools', 'data', 'basaltctl', '.basaltctl-update', '.basaltctl-previous', ...LEGACY_BASALT_ITEMS])
const MAX_DEPTH = 4

async function walk(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth > MAX_DEPTH) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) await walk(join(dir, e.name), depth + 1, out)
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.basalt')) {
      out.push(join(dir, e.name))
    }
  }
}

/**
 * The SHA-256 `hf download` recorded for a file: the second line of
 * `<dir>\.cache\huggingface\download\<file>.metadata` is the LFS etag, which is the file's SHA-256.
 */
export async function hfExpectedSha(path: string): Promise<string | null> {
  try {
    const text = await readFile(join(dirname(path), '.cache', 'huggingface', 'download', `${basename(path)}.metadata`), 'utf8')
    const etag = text.split(/\r?\n/)[1]?.trim().replace(/"/g, '') ?? ''
    return /^[0-9a-f]{64}$/.test(etag) ? etag : null
  } catch {
    return null
  }
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export async function scanPacks(dirs: string[], files: string[], profiles: Profile[], repos: Record<string, string>, checksums: Record<string, string>): Promise<PackInfo[]> {
  const found: string[] = []
  for (const dir of dirs) await walk(dir, 0, found)
  // Files added by hand and packs profiles use, wherever they are.
  for (const f of [...files, ...profiles.map((p) => p.model)]) if (f && !found.some((x) => same(x, f))) found.push(f)

  const out: PackInfo[] = []
  for (const path of found) {
    try {
      const s = await stat(path)
      const repoKey = Object.keys(repos).find((k) => same(k, path))
      out.push({
        path,
        name: basename(path),
        sizeBytes: s.size,
        modifiedAt: s.mtimeMs,
        expectedSha256: await expectedSha(path, checksums),
        repo: repoKey ? (repos[repoKey] ?? null) : null,
        usedBy: profiles.filter((p) => same(p.model, path)).map((p) => p.name)
      })
    } catch {
      // A profile's pack that no longer exists; the Profiles page flags it.
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** SHA-256 of a file, with progress (done, total bytes) a few times a second. */
export async function sha256File(path: string, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<string> {
  const { size } = await stat(path)
  const hash = createHash('sha256')
  let done = 0
  let last = 0
  for await (const chunk of createReadStream(path, { highWaterMark: 8 * 1024 * 1024 })) {
    if (signal?.aborted) throw new Error('cancelled')
    hash.update(chunk as Buffer)
    done += (chunk as Buffer).length
    const now = Date.now()
    if (now - last > 300) {
      last = now
      onProgress(done, size)
    }
  }
  onProgress(done, size)
  return hash.digest('hex')
}

/** The SHA-256 a pack should have: from the `hf download` record, else from basaltctl's own download. */
export async function expectedSha(path: string, checksums: Record<string, string>): Promise<string | null> {
  const own = Object.entries(checksums).find(([k]) => same(k, path))?.[1]
  return (await hfExpectedSha(path)) ?? own ?? null
}

/** Hashes a pack (tens of GB: about 30 s on NVMe) and compares with the recorded SHA-256. */
export async function verifyPack(path: string, checksums: Record<string, string>, report: Report): Promise<VerifyResult> {
  const sha256 = await sha256File(path, (done, size) => report(`Hashing ${basename(path)}: ${(done / 1024 ** 3).toFixed(1)} of ${(size / 1024 ** 3).toFixed(1)} GiB`, done / size))
  const expected = await expectedSha(path, checksums)
  report(expected ? (expected === sha256 ? 'Checksum matches' : 'Checksum does NOT match') : 'Hashed (no recorded checksum to compare with)', 1)
  return { path, sha256, matches: expected ? expected === sha256 : null }
}

const GIB = 1024 ** 3

function eta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds >= 3600) return ` · ${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min left`
  if (seconds >= 60) return ` · ${Math.round(seconds / 60)} min left`
  return ` · ${Math.round(seconds)} s left`
}

/**
 * Downloads a pack from Hugging Face into destDir: parallel ranges (resumable), then the SHA-256
 * the repository published is checked before the file gets its real name. A mismatch deletes it.
 */
export async function downloadPack(req: DownloadRequest, fetchFn: Fetch, token: string | null, report: Report, signal: AbortSignal): Promise<string> {
  const dest = join(req.destDir, basename(req.pack.path))
  try {
    if ((await stat(dest)).size === req.pack.bytes) throw new Error(`${basename(dest)} is already in ${req.destDir}.`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const url = fileUrl(req.repo, req.revision, req.pack.path)
  const name = basename(req.pack.path)
  await parallelDownload(url, dest, req.pack.bytes, {
    fetchFn,
    signal,
    headers: { 'User-Agent': USER_AGENT, ...(req.gated && token ? { Authorization: `Bearer ${token}` } : {}) },
    onProgress: (p) =>
      report(
        `Downloading ${name}: ${(p.done / GIB).toFixed(1)} of ${(p.total / GIB).toFixed(1)} GiB · ${(p.rate / 1048576).toFixed(0)} MB/s${eta((p.total - p.done) / p.rate)}`,
        (p.done / p.total) * 0.95
      )
  })
  const sha = await sha256File(partPath(dest), (done, total) => report(`Checking ${name}: ${(done / GIB).toFixed(1)} of ${(total / GIB).toFixed(1)} GiB`, 0.95 + (done / total) * 0.05), signal)
  if (sha !== req.pack.sha256) {
    await discardPartial(dest)
    throw new Error(`The download of ${name} does not match the checksum the repository published; it was deleted. Try again.`)
  }
  await rename(partPath(dest), dest)
  await discardPartial(dest)
  report(`${name} downloaded and verified`, 1)
  return dest
}

interface HfTreeEntry {
  type: string
  path: string
  lfs?: { oid: string }
}

/** Compares a pack with the same file name on the repo's main branch. */
export async function checkRemote(path: string, repo: string, checksums: Record<string, string>): Promise<RemoteCheck> {
  try {
    const tree = await getJson<HfTreeEntry[]>(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`)
    const name = basename(path)
    const entry = tree.find((e) => e.type === 'file' && basename(e.path) === name)
    const remote = entry?.lfs?.oid ?? null
    const local = await expectedSha(path, checksums)
    return { path, repo, remoteSha256: remote, updateAvailable: remote && local ? remote !== local : null, error: entry ? null : `${name} is not on ${repo}'s main branch.` }
  } catch (error) {
    return { path, repo, remoteSha256: null, updateAvailable: null, error: (error as Error).message }
  }
}
