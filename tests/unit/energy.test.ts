import { describe, expect, it } from 'vitest'
import { hourKey, mergeHours, summarize, totalsDelta } from '../../src/main/energy'
import type { EnergyHour } from '../../src/shared/settings'

const h = (hour: string, gpuWh: number, outputTokens = 0, promptTokens = 0): EnergyHour => ({ hour, gpuWh, restWh: 0, seconds: 3600, promptTokens, outputTokens, requests: 0 })
const prices = { pricePerKwh: 0.3, currency: '€', apiInputPerM: 3, apiOutputPerM: 15 }

describe('energy', () => {
  it('keys hours in local time', () => {
    expect(hourKey(new Date(2026, 11, 14, 9, 59))).toBe('2026-12-14T09')
  })

  it('merges counts of the same hour and keeps hours sorted', () => {
    const merged = mergeHours([h('2026-12-14T10', 100)], [h('2026-12-14T09', 50), h('2026-12-14T10', 25, 1000)])
    expect(merged.map((x) => [x.hour, x.gpuWh, x.outputTokens])).toEqual([['2026-12-14T09', 50, 0], ['2026-12-14T10', 125, 1000]])
  })

  it('sums periods, costs and the API-price comparison', () => {
    const now = new Date(2026, 11, 14, 12)
    const hours = [h('2026-12-14T10', 400, 2_000_000, 1_000_000), h('2026-12-10T10', 600), h('2026-11-30T10', 1000)]
    const s = summarize(hours, now, prices, null)
    const [today, week, month, all] = s.periods
    expect(today).toMatchObject({ kwh: 0.4, outputTokens: 2_000_000 })
    expect(today?.cost).toBeCloseTo(0.12)
    expect(today?.apiCost).toBeCloseTo(3 + 30)
    expect(week?.kwh).toBeCloseTo(1.0)
    expect(month?.kwh).toBeCloseTo(1.0)
    expect(all?.kwh).toBeCloseTo(2.0)
    expect(s.whPerMillion).toBeCloseTo(1000) // 2 kWh over 2M output tokens
    expect(s.days).toHaveLength(30)
    expect(s.days.at(-1)).toMatchObject({ day: '2026-12-14', kwh: 0.4 })
  })

  it('takes the first totals reading as the baseline and survives a counter reset', () => {
    const a = { requests: 10, prompt: 500, written: 1000 }
    expect(totalsDelta(null, a)).toEqual({ requests: 0, prompt: 0, written: 0 })
    expect(totalsDelta(a, { requests: 12, prompt: 600, written: 1500 })).toEqual({ requests: 2, prompt: 100, written: 500 })
    expect(totalsDelta(a, { requests: 1, prompt: 20, written: 40 })).toEqual({ requests: 1, prompt: 20, written: 40 })
  })
})
