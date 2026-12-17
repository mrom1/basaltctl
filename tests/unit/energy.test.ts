import { describe, expect, it } from 'vitest'
import { EnergyMeter, hourKey, mergeHours, MINUTES_KEPT, PowerMinutes, summarize, totalsDelta } from '../../src/main/energy'
import { DEFAULT_COMPARE_MODELS } from '../../src/shared/apiPricing'
import { parseSettings, type EnergyHour } from '../../src/shared/settings'
import type { GpuSample } from '../../src/shared/ipc'

const h = (hour: string, gpuWh: number, outputTokens = 0, promptTokens = 0, over: Partial<EnergyHour> = {}): EnergyHour => ({
  hour,
  gpuWh,
  cpuWh: 0,
  cpuSeconds: 0,
  seconds: 3600,
  busySeconds: 0,
  promptTokens,
  cachedTokens: 0,
  outputTokens,
  requests: 0,
  cacheTracked: false,
  ...over
})
const prices = { pricePerKwh: 0.3, currencyCode: 'EUR' }
const sample = (t: number, powerW: number | null): GpuSample => ({ t, index: 0, name: 'GPU', powerW, memUsedMib: 0, memTotalMib: 0, utilPct: null, tempC: null, limitW: null, uuid: '' })

describe('energy', () => {
  it('keys hours in local time', () => {
    expect(hourKey(new Date(2026, 11, 14, 9, 59))).toBe('2026-12-14T09')
  })

  it('merges counts of the same hour and keeps hours sorted', () => {
    const merged = mergeHours([h('2026-12-14T10', 100)], [h('2026-12-14T09', 50), h('2026-12-14T10', 25, 1000)])
    expect(merged.map((x) => [x.hour, x.gpuWh, x.outputTokens])).toEqual([['2026-12-14T09', 50, 0], ['2026-12-14T10', 125, 1000]])
  })

  it('merges the new fields and ORs cacheTracked', () => {
    const merged = mergeHours([h('2026-12-14T10', 100, 0, 10, { cpuWh: 5, cpuSeconds: 60, busySeconds: 30, cachedTokens: 4 })], [h('2026-12-14T10', 10, 0, 5, { cpuWh: 5, cpuSeconds: 60, busySeconds: 30, cachedTokens: 6, cacheTracked: true })])
    expect(merged[0]).toMatchObject({ gpuWh: 110, cpuWh: 10, cpuSeconds: 120, busySeconds: 60, cachedTokens: 10, cacheTracked: true })
  })

  it('sums periods, costs and the new fields', () => {
    const now = new Date(2026, 11, 14, 12)
    const hours = [
      h('2026-12-14T10', 400, 2_000_000, 1_000_000, { cpuWh: 100, cpuSeconds: 1800, busySeconds: 1800, cachedTokens: 400_000, requests: 3, cacheTracked: true }),
      h('2026-12-10T10', 600),
      h('2026-11-30T10', 1000)
    ]
    const s = summarize(hours, now, prices, null, null)
    const [today, week, month, all] = s.periods
    expect(s.currency).toBe('EUR')
    expect(today).toMatchObject({ gpuKwh: 0.4, cpuKwh: 0.1, kwh: 0.5, busyHours: 0.5, cpuHours: 0.5, cachedTokens: 400_000, requests: 3, cacheComplete: true, outputTokens: 2_000_000 })
    expect(today?.cost).toBeCloseTo(0.15)
    expect(week?.kwh).toBeCloseTo(1.1)
    expect(month?.kwh).toBeCloseTo(1.1)
    expect(all?.kwh).toBeCloseTo(2.1)
    expect(all?.cacheComplete).toBe(true)
    expect(s.whPerMillion).toBeCloseTo(1050) // 2.1 kWh over 2M output tokens
    expect(s.liveWatts).toBeNull()
    expect(s.liveCpuWatts).toBeNull()
  })

  it('flags a period incomplete when an hour with prompt tokens has no cache tracking', () => {
    const now = new Date(2026, 11, 14, 12)
    const s = summarize([h('2026-12-14T10', 100, 0, 500, { cacheTracked: false })], now, prices, null, null)
    expect(s.periods[0]?.cacheComplete).toBe(false)
  })

  it('takes the first totals reading as the baseline, and a smaller one as a new baseline (never adds lifetime totals)', () => {
    const a = { requests: 10, prompt: 500, reused: 100, written: 1000 }
    expect(totalsDelta(null, a)).toEqual({ requests: 0, prompt: 0, reused: 0, written: 0 })
    expect(totalsDelta(a, { requests: 12, prompt: 600, reused: 180, written: 1500 })).toEqual({ requests: 2, prompt: 100, reused: 80, written: 500 })
    expect(totalsDelta(a, { requests: 1, prompt: 20, reused: 0, written: 40 })).toEqual({ requests: 0, prompt: 0, reused: 0, written: 0 })
  })

  it('counts another profile on the same port from its own baseline', async () => {
    const totals: Record<string, { requests: number; prompt: number; written: number }> = {
      full: { requests: 100, prompt: 1_000_000, written: 200_000 },
      light: { requests: 5000, prompt: 90_000_000, written: 9_000_000 }
    }
    let profile = 'full'
    const saved: EnergyHour[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => ({ json: async () => ({ totals: totals[profile] }) })) as unknown as typeof fetch
    try {
      const meter = new EnergyMeter({
        getSettings: () => ({ energyHours: [] }) as never,
        saveHours: async (h) => void saved.push(...h),
        running: () => ({ port: 8090, apiKey: null, gpu: 0, source: `${profile}@8090` })
      })
      await meter.dispose() // first reading: the baseline
      totals.full = { requests: 101, prompt: 1_001_000, written: 200_500 }
      profile = 'light'
      await meter.dispose() // another profile, same port: a new baseline, nothing counted
      totals.light = { requests: 5001, prompt: 90_000_400, written: 9_000_100 }
      await meter.dispose()
      const written = saved.reduce((s, x) => s + x.outputTokens, 0)
      expect(written).toBe(100)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('records cached tokens, cacheTracked and busy time from /metrics and GPU samples', async () => {
    const saved: EnergyHour[] = []
    let body: { totals: { requests: number; prompt: number; reused: number; written: number }; live: { slots: { active: number } } } = {
      totals: { requests: 0, prompt: 0, reused: 0, written: 0 },
      live: { slots: { active: 0 } }
    }
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => ({ json: async () => body })) as unknown as typeof fetch
    try {
      const meter = new EnergyMeter({
        getSettings: () => ({ energyHours: [] }) as never,
        saveHours: async (h) => void saved.push(...h),
        running: () => ({ port: 8090, apiKey: null, gpu: 0, source: 'p@8090' })
      })
      await meter.dispose() // baseline, nothing counted
      body = { totals: { requests: 2, prompt: 1000, reused: 400, written: 300 }, live: { slots: { active: 1 } } }
      await meter.dispose() // a request ran: cached tokens and cacheTracked counted, busy now
      meter.onGpuSamples([sample(1000, 120)]) // first sample: no interval yet
      meter.onGpuSamples([sample(2000, 120)]) // one second of busy time
      await meter.dispose() // flush the GPU record
      const hour = saved.find((x) => x.promptTokens === 1000)
      expect(hour).toMatchObject({ cachedTokens: 400, cacheTracked: true, outputTokens: 300, requests: 2 })
      const busy = saved.filter((x) => x.busySeconds > 0)
      expect(busy.reduce((s, x) => s + x.busySeconds, 0)).toBe(1)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('parses a settings file written before the new energy fields, defaulting them', () => {
    const r = parseSettings({
      version: 1,
      energy: { pricePerKwh: 0.25, currency: '£', apiInputPerM: 1, apiOutputPerM: 2 },
      energyHours: [{ hour: '2026-12-14T10', gpuWh: 5, seconds: 60, promptTokens: 10, outputTokens: 2, requests: 1 }]
    })
    expect(r.success).toBe(true)
    expect(r.data?.energy).toMatchObject({ pricePerKwh: 0.25, currencyCode: 'EUR', usdRate: 0.93, usdRateDate: null, configured: false, compareModels: [...DEFAULT_COMPARE_MODELS] })
    expect(r.data?.energyHours[0]).toMatchObject({ gpuWh: 5, cpuWh: 0, cpuSeconds: 0, busySeconds: 0, cachedTokens: 0, cacheTracked: false })
  })

  it('counts no busy time when no slot is active and nothing was written', async () => {
    const saved: EnergyHour[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => ({ json: async () => ({ totals: { requests: 1, prompt: 10, reused: 0, written: 0 }, live: { slots: { active: 0 } } }) })) as unknown as typeof fetch
    try {
      const meter = new EnergyMeter({
        getSettings: () => ({ energyHours: [] }) as never,
        saveHours: async (h) => void saved.push(...h),
        running: () => ({ port: 8090, apiKey: null, gpu: 0, source: 'p@8090' })
      })
      await meter.dispose()
      meter.onGpuSamples([sample(1000, 120)])
      meter.onGpuSamples([sample(2000, 120)])
      await meter.dispose()
      expect(saved.length).toBeGreaterThan(0)
      expect(saved.every((x) => x.busySeconds === 0)).toBe(true)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('books CPU power with each GPU interval while the reading is fresh, and not a stale one', () => {
    let run: { port: number; apiKey: null; gpu: number; source: string } | null = { port: 8090, apiKey: null, gpu: 0, source: 'p@8090' }
    const meter = new EnergyMeter({ getSettings: () => ({ energyHours: [], energy: { pricePerKwh: 0.3, currencyCode: 'EUR' } }) as never, saveHours: async () => {}, running: () => run })
    const t0 = new Date(2026, 11, 14, 10).getTime()
    meter.onGpuSamples([sample(t0, 100)])
    meter.onCpuWatts(72, t0 + 1000)
    meter.onGpuSamples([sample(t0 + 2000, 100)]) // 2 s with a fresh CPU reading
    meter.onGpuSamples([sample(t0 + 6000, 100)]) // the reading is 5 s old now: GPU only
    const [hour] = meter.hours('2026-12-14')
    expect(hour?.cpuSeconds).toBeCloseTo(2)
    expect(hour?.cpuWh).toBeCloseTo((72 * 2) / 3600)
    expect(hour?.seconds).toBeCloseTo(6)
    expect(hour?.gpuWh).toBeCloseTo((100 * 6) / 3600)

    meter.onCpuWatts(null, t0 + 6500) // the service lost its reading
    meter.onGpuSamples([sample(t0 + 7000, 100)])
    expect(meter.hours('2026-12-14')[0]?.cpuSeconds).toBeCloseTo(2)

    run = null
    meter.onCpuWatts(80, Date.now())
    meter.onGpuSamples([sample(Date.now(), 100)])
    expect(meter.summary().liveCpuWatts).toBeNull() // Basalt is not running
  })
})
describe('power minutes', () => {
  it('averages each minute, keeps CPU null where it was not measured, and counts busy time', () => {
    const m = new PowerMinutes()
    const t0 = 60_000 * 1000
    m.add(t0 + 1000, 1, 100, null, false)
    m.add(t0 + 2000, 1, 300, 80, true)
    m.add(t0 + 61_000, 1, 50, null, false) // the next minute closes the first
    const list = m.list(0)
    expect(list).toHaveLength(2)
    expect(list[0]).toEqual({ t: t0, gpuW: 200, cpuW: 80, busy: 0.5 })
    expect(list[1]).toEqual({ t: t0 + 60_000, gpuW: 50, cpuW: null, busy: 0 })
    expect(m.finished()).toHaveLength(1)
    expect(m.list(t0 + 60_000)).toHaveLength(1)
  })

  it('keeps two days, puts minutes read from disk first and counts changes for saving', () => {
    const m = new PowerMinutes()
    const t0 = 60_000 * 5000
    m.add(t0, 1, 100, null, false)
    m.add(t0 + 60_000, 1, 100, null, false)
    const before = m.changes
    m.prepend([{ t: t0 - 60_000, gpuW: 1, cpuW: null, busy: 0 }, { t: t0, gpuW: 2, cpuW: null, busy: 0 }])
    expect(m.changes).toBeGreaterThan(before)
    expect(m.finished().map((x) => x.t)).toEqual([t0 - 60_000, t0]) // the saved copy of t0 is not doubled
    expect(m.finished()[1]?.gpuW).toBe(100)
    for (let i = 2; i < MINUTES_KEPT + 10; i++) m.add(t0 + i * 60_000, 1, 10, null, false)
    expect(m.finished()).toHaveLength(MINUTES_KEPT)
    m.clear()
    expect(m.list(0)).toEqual([])
  })
})
