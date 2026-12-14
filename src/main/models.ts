import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { PackInfo, RemoteCheck, VerifyResult } from '@shared/ipc'
import type { Profile } from '@shared/settings'
import type { Report } from './fixes'
import { getJson } from './util/download'

const SKIP = new Set(['.venv', 'node_modules', '.git', '.cache', 'serve', 'bin', 'docs', 'tools', 'data', 'basaltdeck', '.basaltdeck-update', '.basaltdeck-previous'])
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

export async function scanPacks(dirs: string[], profiles: Profile[], repos: Record<string, string>): Promise<PackInfo[]> {
  const found: string[] = []
  for (const dir of dirs) await walk(dir, 0, found)
  // Packs profiles use but that sit outside the searched folders.
  for (const p of profiles) if (!found.some((f) => same(f, p.model))) found.push(p.model)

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
        expectedSha256: await hfExpectedSha(path),
        repo: repoKey ? (repos[repoKey] ?? null) : null,
        usedBy: profiles.filter((p) => same(p.model, path)).map((p) => p.name)
      })
    } catch {
      // A profile's pack that no longer exists; the Profiles page flags it.
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Hashes a pack (tens of GB: a minute or two on NVMe) and compares with the recorded SHA-256. */
export async function verifyPack(path: string, report: Report): Promise<VerifyResult> {
  const { size } = await stat(path)
  const hash = createHash('sha256')
  let done = 0
  let last = 0
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path, { highWaterMark: 8 * 1024 * 1024 })
    stream.on('data', (chunk) => {
      hash.update(chunk)
      done += chunk.length
      const now = Date.now()
      if (now - last > 300) {
        last = now
        report(`Hashing ${basename(path)}: ${(done / 1024 ** 3).toFixed(1)} of ${(size / 1024 ** 3).toFixed(1)} GiB`, done / size)
      }
    })
    stream.on('error', reject)
    stream.on('end', () => resolve())
  })
  const sha256 = hash.digest('hex')
  const expected = await hfExpectedSha(path)
  report(expected ? (expected === sha256 ? 'Checksum matches' : 'Checksum does NOT match') : 'Hashed (no recorded checksum to compare with)', 1)
  return { path, sha256, matches: expected ? expected === sha256 : null }
}

interface HfTreeEntry {
  type: string
  path: string
  lfs?: { oid: string }
}

/** Compares a pack with the same file name on the repo's main branch. */
export async function checkRemote(path: string, repo: string): Promise<RemoteCheck> {
  try {
    const tree = await getJson<HfTreeEntry[]>(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`)
    const name = basename(path)
    const entry = tree.find((e) => e.type === 'file' && basename(e.path) === name)
    const remote = entry?.lfs?.oid ?? null
    const local = await hfExpectedSha(path)
    return { path, repo, remoteSha256: remote, updateAvailable: remote && local ? remote !== local : null, error: entry ? null : `${name} is not on ${repo}'s main branch.` }
  } catch (error) {
    return { path, repo, remoteSha256: null, updateAvailable: null, error: (error as Error).message }
  }
}
