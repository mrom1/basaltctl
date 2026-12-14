import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HfPack, HfRepo } from '@shared/ipc'

export interface HfLink {
  /** "owner/name" */
  repo: string
  revision?: string
  file?: string
}

/**
 * "https://huggingface.co/owner/name", ".../tree/main", ".../blob/main/x.basalt",
 * ".../resolve/<rev>/dir/x.basalt", "hf.co/owner/name" and "owner/name".
 */
export function parseHfLink(input: string): HfLink | null {
  const text = input.trim().replace(/\/+$/, '')
  const short = /^([\w.-]+\/[\w.-]+)$/.exec(text)
  if (short?.[1]) return { repo: short[1] }
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return null
  }
  if (!/^(www\.)?(huggingface\.co|hf\.co)$/i.test(url.hostname)) return null
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  if (parts.length < 2 || ['datasets', 'spaces', 'models', 'api'].includes(parts[0] ?? '')) return null
  const link: HfLink = { repo: `${parts[0]}/${parts[1]}` }
  if ((parts[2] === 'blob' || parts[2] === 'resolve' || parts[2] === 'tree') && parts[3]) {
    link.revision = parts[3]
    const rest = parts.slice(4).join('/')
    if (rest.toLowerCase().endsWith('.basalt')) link.file = rest
  }
  return /^[\w.-]+\/[\w.-]+$/.test(link.repo) ? link : null
}

interface HubSibling {
  rfilename: string
  size?: number
  lfs?: { sha256?: string; size?: number }
}

/** The repository's .basalt packs, smallest first, and the Basalt configs it ships beside them. */
export function pickPacks(siblings: HubSibling[]): { packs: HfPack[]; configs: string[] } {
  const packs = siblings
    .filter((s) => s.rfilename.toLowerCase().endsWith('.basalt') && s.lfs?.sha256)
    .map((s) => ({ path: s.rfilename, bytes: s.lfs?.size ?? s.size ?? 0, sha256: s.lfs?.sha256 ?? '' }))
    .sort((a, b) => a.bytes - b.bytes)
  const configs = siblings.map((s) => s.rfilename).filter((f) => /\.json$/i.test(f) && /basalt/i.test(f))
  return { packs, configs }
}

export const fileUrl = (repo: string, revision: string, path: string): string =>
  `https://huggingface.co/${repo}/resolve/${revision}/${path.split('/').map(encodeURIComponent).join('/')}`

/**
 * A Hugging Face token for gated or private repositories: HF_TOKEN, else the one `hf auth login`
 * saved. It is only ever sent to huggingface.co.
 */
export async function hfToken(): Promise<string | null> {
  const env = process.env['HF_TOKEN']?.trim()
  if (env) return env
  try {
    const saved = (await readFile(join(homedir(), '.cache', 'huggingface', 'token'), 'utf8')).trim()
    return saved || null
  } catch {
    return null
  }
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** The repository as the Hub describes it, pinned to its current commit. */
export async function describeRepo(link: HfLink, fetchFn: Fetch, token: string | null): Promise<HfRepo> {
  const rev = link.revision && link.revision !== 'main' ? `/revision/${encodeURIComponent(link.revision)}` : ''
  const res = await fetchFn(`https://huggingface.co/api/models/${link.repo}${rev}?blobs=true`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(20_000)
  })
  if (res.status === 401 || res.status === 403) {
    throw new Error(token ? 'Hugging Face refused the saved token for this repository (gated: accept its terms on the website first).' : 'This repository needs a Hugging Face login (gated or private). Log in with `hf auth login`, then try again.')
  }
  if (res.status === 404) throw new Error(`Hugging Face has no model repository "${link.repo}".`)
  if (!res.ok) throw new Error(`Hugging Face answered HTTP ${res.status}.`)
  const b = (await res.json()) as { id?: string; sha?: string; gated?: boolean | string; siblings?: HubSibling[] }
  if (!b.sha || !Array.isArray(b.siblings)) throw new Error('Hugging Face did not list the files of this repository.')
  const { packs, configs } = pickPacks(b.siblings)
  if (!packs.length) {
    const gguf = b.siblings.some((s) => s.rfilename.toLowerCase().endsWith('.gguf'))
    throw new Error(gguf
      ? 'This repository has GGUF files, not .basalt packs. Basalt runs its own format; GGUFs have to be converted with Basalt\'s tools/convert first.'
      : 'This repository has no .basalt files.')
  }
  return { repo: b.id ?? link.repo, revision: b.sha, gated: !!b.gated, packs, configs, preselect: link.file ?? null }
}
