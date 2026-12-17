import { dirname } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { ApiModel, PriceCatalog } from '@shared/apiPricing'
import { parseOpenRouterModels } from '@shared/apiPricing'

export type FetchFn = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'

const MAX_AGE_MS = 24 * 3600 * 1000

/**
 * The price list, cached in a JSON file ({ fetchedAt, models }). get(refresh): with refresh, or when
 * the file is missing, unreadable or older than MAX_AGE_MS, fetches OPENROUTER_MODELS_URL, parses
 * with parseOpenRouterModels, writes the file, returns { fetchedAt, models, error: null }. A failed
 * fetch returns the cached models (or an empty catalog) with error = the message; it never throws.
 * Concurrent calls share one in-flight fetch.
 */
export function createPriceCatalog(deps: { file: string; fetch: FetchFn; now?: () => number }): { get(refresh: boolean): Promise<PriceCatalog> } {
  const now = deps.now ?? (() => Date.now())
  let inflight: Promise<PriceCatalog> | null = null

  const readCache = (): { fetchedAt: number | null; models: ApiModel[] } => {
    try {
      const raw = JSON.parse(readFileSync(deps.file, 'utf8')) as { fetchedAt?: unknown; models?: unknown }
      if (typeof raw.fetchedAt === 'number' && Array.isArray(raw.models)) return { fetchedAt: raw.fetchedAt, models: raw.models as ApiModel[] }
    } catch {
      // Missing or unreadable: treated as never fetched.
    }
    return { fetchedAt: null, models: [] }
  }

  const fetchFresh = async (): Promise<PriceCatalog> => {
    try {
      const res = await deps.fetch(OPENROUTER_MODELS_URL)
      if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
      const models = parseOpenRouterModels(await res.json())
      const fetchedAt = now()
      mkdirSync(dirname(deps.file), { recursive: true })
      writeFileSync(deps.file, JSON.stringify({ fetchedAt, models }))
      return { fetchedAt, models, error: null }
    } catch (e) {
      const cached = readCache()
      return { ...cached, error: e instanceof Error ? e.message : String(e) }
    }
  }

  return {
    get(refresh: boolean): Promise<PriceCatalog> {
      if (!refresh) {
        const cached = readCache()
        if (cached.fetchedAt !== null && now() - cached.fetchedAt <= MAX_AGE_MS) return Promise.resolve({ ...cached, error: null })
      }
      inflight ??= fetchFresh().finally(() => {
        inflight = null
      })
      return inflight
    }
  }
}

/**
 * Local currency per 1 USD from https://api.frankfurter.dev/v1/latest?base=USD&symbols=<CODE>.
 * 'USD' -> { rate: 1, date: null, error: null } without fetching. Code must match /^[A-Z]{3}$/
 * else { rate: null, date: null, error: 'Unknown currency' }. Errors -> { rate: null, date: null,
 * error: message }; never throws.
 */
export async function fetchUsdRate(code: string, fetch: FetchFn): Promise<{ rate: number | null; date: string | null; error: string | null }> {
  if (code === 'USD') return { rate: 1, date: null, error: null }
  if (!/^[A-Z]{3}$/.test(code)) return { rate: null, date: null, error: 'Unknown currency' }
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=USD&symbols=${code}`)
    if (!res.ok) throw new Error(`Frankfurter answered ${res.status}`)
    const answer = (await res.json()) as { date?: unknown; rates?: Record<string, unknown> }
    const rate = answer.rates?.[code]
    if (typeof rate !== 'number' || !Number.isFinite(rate)) throw new Error('Frankfurter has no rate for this currency')
    return { rate, date: typeof answer.date === 'string' ? answer.date : null, error: null }
  } catch (e) {
    return { rate: null, date: null, error: e instanceof Error ? e.message : String(e) }
  }
}