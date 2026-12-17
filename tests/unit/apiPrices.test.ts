import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPriceCatalog, fetchUsdRate, OPENROUTER_MODELS_URL } from '../../src/main/apiPrices'
import type { FetchFn } from '../../src/main/apiPrices'

const dirs: string[] = []
const tempFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'apiprices-'))
  dirs.push(dir)
  return join(dir, 'prices.json')
}
const answer = (data: unknown[]): FetchFn => async () => ({ ok: true, status: 200, json: async () => ({ data }) })
const modelsAnswer = [{ id: 'a/b', name: 'A B', is_open_weight: false, pricing: { prompt: '0.000001', completion: '0.000005' } }]

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('createPriceCatalog', () => {
  it('serves a fresh cache file without fetching', async () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ fetchedAt: 1000, models: modelsAnswer }))
    let calls = 0
    const catalog = createPriceCatalog({ file, fetch: async () => ((calls += 1), { ok: true, status: 200, json: async () => ({ data: [] }) }), now: () => 1000 + 3600_000 })
    const got = await catalog.get(false)
    expect(calls).toBe(0)
    expect(got).toEqual({ fetchedAt: 1000, models: modelsAnswer, error: null })
  })

  it('fetches and rewrites when the cache is stale or refresh is asked', async () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ fetchedAt: 1000, models: [] }))
    const fetch = answer(modelsAnswer)
    const catalog = createPriceCatalog({ file, fetch, now: () => 1000 + 25 * 3600_000 })
    const stale = await catalog.get(false)
    expect(stale.error).toBeNull()
    expect(stale.fetchedAt).toBe(1000 + 25 * 3600_000)
    expect(JSON.parse(readFileSync(file, 'utf8')).fetchedAt).toBe(1000 + 25 * 3600_000)
    const refreshed = await catalog.get(true)
    expect(refreshed.fetchedAt).toBe(1000 + 25 * 3600_000)
  })

  it('keeps the cached models and sets the error when the fetch fails', async () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ fetchedAt: 1000, models: modelsAnswer }))
    const catalog = createPriceCatalog({ file, fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }), now: () => 1000 + 25 * 3600_000 })
    const got = await catalog.get(false)
    expect(got).toEqual({ fetchedAt: 1000, models: modelsAnswer, error: 'OpenRouter answered 503' })
  })

  it('never fetched means an empty catalog with the error', async () => {
    const catalog = createPriceCatalog({ file: join(tempFile(), 'missing.json'), fetch: async () => { throw new Error('offline') } })
    expect(await catalog.get(false)).toEqual({ fetchedAt: null, models: [], error: 'offline' })
  })

  it('shares one in-flight fetch between concurrent calls', async () => {
    let calls = 0
    const catalog = createPriceCatalog({ file: join(tempFile(), 'x.json'), fetch: async (url) => { calls += 1; expect(url).toBe(OPENROUTER_MODELS_URL); return { ok: true, status: 200, json: async () => ({ data: modelsAnswer }) } } })
    const [a, b] = await Promise.all([catalog.get(true), catalog.get(true)])
    expect(calls).toBe(1)
    expect(a.models).toEqual(b.models)
  })
})

describe('fetchUsdRate', () => {
  it('answers USD without fetching', async () => {
    let calls = 0
    expect(await fetchUsdRate('USD', async () => ((calls += 1), { ok: true, status: 200, json: async () => ({}) }))).toEqual({ rate: 1, date: null, error: null })
    expect(calls).toBe(0)
  })

  it('parses the Frankfurter answer', async () => {
    const got = await fetchUsdRate('EUR', async () => ({ ok: true, status: 200, json: async () => ({ amount: 1.0, base: 'USD', date: '2026-12-16', rates: { EUR: 0.85 } }) }))
    expect(got).toEqual({ rate: 0.85, date: '2026-12-16', error: null })
  })

  it('rejects a bad code without fetching', async () => {
    let calls = 0
    const got = await fetchUsdRate('eu', async () => ((calls += 1), { ok: true, status: 200, json: async () => ({}) }))
    expect(got).toEqual({ rate: null, date: null, error: 'Unknown currency' })
    expect(calls).toBe(0)
  })

  it('reports failures without throwing', async () => {
    expect(await fetchUsdRate('EUR', async () => ({ ok: false, status: 500, json: async () => ({}) }))).toMatchObject({ rate: null, error: 'Frankfurter answered 500' })
    expect(await fetchUsdRate('EUR', async () => { throw new Error('offline') })).toMatchObject({ rate: null, date: null, error: 'offline' })
  })
})