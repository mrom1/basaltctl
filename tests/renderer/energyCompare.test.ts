import { describe, expect, it } from 'vitest'
import { apiCostLocal, type ApiModel } from '../../src/shared/apiPricing'
import { compareRows, searchModels } from '../../src/renderer/src/features/energy/ApiComparison'

const model = (id: string, name: string, over: Partial<ApiModel> = {}): ApiModel => ({
  id,
  name,
  inPerM: 3,
  outPerM: 15,
  cacheReadPerM: 0.3,
  openWeights: false,
  ...over
})

const period = { promptTokens: 1_000_000, cachedTokens: 400_000, outputTokens: 200_000, cost: 1 }

describe('compareRows', () => {
  it('gives a null model, cost and saved for an id not in the catalog', () => {
    const [row] = compareRows(['no/such-model'], [model('a/b', 'A/B')], period, 2)
    expect(row).toEqual({ id: 'no/such-model', model: null, cost: null, saved: null })
  })

  it('keeps one row per id, in order', () => {
    const rows = compareRows(['b/b', 'a/a', 'c/c'], [model('a/a', 'A'), model('b/b', 'B'), model('c/c', 'C')], period, 1)
    expect(rows.map((r) => r.id)).toEqual(['b/b', 'a/a', 'c/c'])
  })

  it('prices cached tokens at the cache price and signs saved against the period cost', () => {
    const m = model('x/y', 'X/Y')
    const row = compareRows(['x/y'], [m], period, 2)[0]!
    // fresh 600k at 3/M = 1.80, cached 400k at 0.3/M = 0.12, output 200k at 15/M = 3.00; USD 4.92 * 2
    expect(row.cost).toBeCloseTo(apiCostLocal(period, m, 2), 10)
    expect(row.cost).toBeCloseTo(9.84, 10)
    expect(row.saved).toBeCloseTo(9.84 - period.cost, 10)
  })

  it('makes saved negative when the API would cost less than the electricity bill', () => {
    const cheap = model('x/y', 'X/Y', { inPerM: 0.1, outPerM: 0.2, cacheReadPerM: 0.01 })
    const row = compareRows(['x/y'], [cheap], period, 1)[0]!
    expect(row.cost as number).toBeLessThan(period.cost)
    expect(row.saved as number).toBeLessThan(0)
    expect(row.saved).toBeCloseTo((row.cost as number) - period.cost, 10)
  })

  it('prices cached tokens at the input price when the model has no cache price', () => {
    const m = model('x/y', 'X/Y', { cacheReadPerM: null })
    const row = compareRows(['x/y'], [m], period, 1)[0]!
    expect(row.cost).toBeCloseTo(apiCostLocal(period, m, 1), 10)
  })
})

describe('searchModels', () => {
  const catalog = [
    model('a/one', 'Alpha One'),
    model('b/two', 'Beta Two'),
    model('c/three', 'Gamma Three', { openWeights: true })
  ]

  it('returns nothing for a query under two trimmed characters', () => {
    expect(searchModels(catalog, ' a ', [])).toEqual([])
    expect(searchModels(catalog, '', [])).toEqual([])
  })

  it('matches name or id, case-insensitively', () => {
    expect(searchModels(catalog, 'ALPHA', []).map((m) => m.id)).toEqual(['a/one'])
    expect(searchModels(catalog, 'two', []).map((m) => m.id)).toEqual(['b/two'])
    expect(searchModels(catalog, 'gamma', []).map((m) => m.id)).toEqual(['c/three'])
  })

  it('excludes ids already compared', () => {
    expect(searchModels(catalog, 'th', []).map((m) => m.id)).toEqual(['c/three'])
    expect(searchModels(catalog, 'th', ['c/three']).map((m) => m.id)).toEqual([])
  })

  it('keeps catalog order and stops at the limit', () => {
    const many = Array.from({ length: 12 }, (_, i) => model(`m/${i}`, `Model ${i}`))
    expect(searchModels(many, 'model', []).map((m) => m.id)).toEqual(many.slice(0, 8).map((m) => m.id))
    expect(searchModels(many, 'model', [], 3).map((m) => m.id)).toEqual(['m/0', 'm/1', 'm/2'])
  })
})