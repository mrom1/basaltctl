import { describe, expect, it } from 'vitest'
import { apiCostLocal, CURRENCIES, currencyCodeFromSymbol, formatMoney, parseOpenRouterModels } from '../../src/shared/apiPricing'
import type { ApiModel } from '../../src/shared/apiPricing'

const model = (over: Partial<ApiModel> = {}): ApiModel => ({ id: 'x/y', name: 'X Y', inPerM: 2, outPerM: 10, cacheReadPerM: 0.1, openWeights: false, ...over })

describe('apiPricing', () => {
  it('prices tokens at the model rates in local currency', () => {
    // (0.4M * 2 + 0.6M * 0.1 + 0.1M * 10) / 1e6 * 0.5 = 0.93
    expect(apiCostLocal({ promptTokens: 1_000_000, cachedTokens: 600_000, outputTokens: 100_000 }, model(), 0.5)).toBeCloseTo(0.93)
  })

  it('charges cached tokens at inPerM when the model has no cache price', () => {
    expect(apiCostLocal({ promptTokens: 1_000_000, cachedTokens: 600_000, outputTokens: 100_000 }, model({ cacheReadPerM: null }), 0.5)).toBeCloseTo((0.4 * 2 + 0.6 * 2 + 0.1 * 10) * 0.5)
  })

  it('clamps cached tokens to the prompt count', () => {
    expect(apiCostLocal({ promptTokens: 1_000_000, cachedTokens: 2_000_000, outputTokens: 100_000 }, model(), 0.5)).toBeCloseTo((1.0 * 0.1 + 0.1 * 10) * 0.5)
  })

  it('parses OpenRouter models, skipping variants and bad prices', () => {
    const models = parseOpenRouterModels({
      data: [
        { id: 'b/second', name: 'B Second', is_open_weight: false, pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001' } },
        { id: 'a/first:batch', name: 'A First', pricing: { prompt: '0.000001', completion: '0.000005' } },
        { id: 'c/variable', name: 'C Variable', pricing: { prompt: '-1', completion: '0.000005' } },
        { id: 'd/noprice', name: 'D No Price', pricing: { completion: '0.000005' } },
        { id: 'e/nocache', name: 'E No Cache', is_open_weight: true, pricing: { prompt: '0.000003', completion: '0.000015' } }
      ]
    })
    expect(models.map((m) => m.name)).toEqual(['B Second', 'E No Cache'])
    expect(models[0]).toMatchObject({ id: 'b/second', name: 'B Second', inPerM: 2, outPerM: 10, openWeights: false })
    expect(models[0]?.cacheReadPerM).toBeCloseTo(0.1)
    expect(models[1]).toMatchObject({ id: 'e/nocache', inPerM: 3, outPerM: 15, cacheReadPerM: null, openWeights: true })
  })

  it('throws when the answer has no data array', () => {
    expect(() => parseOpenRouterModels({})).toThrow('Unexpected answer from OpenRouter')
    expect(() => parseOpenRouterModels(null)).toThrow('Unexpected answer from OpenRouter')
  })

  it('maps old currency symbols to codes', () => {
    expect(currencyCodeFromSymbol('€')).toBe('EUR')
    expect(currencyCodeFromSymbol('$')).toBe('USD')
    expect(currencyCodeFromSymbol('£')).toBe('GBP')
    expect(currencyCodeFromSymbol('kr')).toBe('SEK')
    expect(currencyCodeFromSymbol(' chf ')).toBe('CHF')
    expect(currencyCodeFromSymbol('xx')).toBe('EUR')
    expect(currencyCodeFromSymbol('')).toBe('EUR')
  })

  it('lists every picker currency once', () => {
    expect(CURRENCIES.map((c) => c.code)).toEqual(['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'CAD', 'AUD', 'NZD', 'JPY', 'CNY', 'INR', 'BRL', 'ZAR'])
  })

  it('formats money with two digits below ten and none above', () => {
    expect(formatMoney(0.93, 'EUR')).toBe('€0.93')
    expect(formatMoney(0.93, 'USD')).toBe('US$0.93')
    expect(formatMoney(1234.4, 'EUR')).toBe('€1,234')
    expect(formatMoney(-12.3, 'GBP')).toBe('-£12')
  })
})