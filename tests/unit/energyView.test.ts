import { describe, expect, it } from 'vitest'
import { avgWatts, buckets, metricValue, niceScale, parents, step, viewTitle } from '../../src/shared/energyView'
import type { EnergyHour } from '../../src/shared/settings'

const h = (hour: string, wh: number, extra: Partial<EnergyHour> = {}): EnergyHour =>
  ({ hour, gpuWh: wh, cpuWh: 0, cpuSeconds: 0, seconds: 3600, busySeconds: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, requests: 0, cacheTracked: false, ...extra })
const NOW = new Date(2026, 11, 14, 15, 30)

describe('energy views', () => {
  const hours = [h('2026-12-14T09', 350, { outputTokens: 1000, requests: 3 }), h('2026-12-14T10', 200), h('2026-12-01T00', 100), h('2026-11-30T23', 70), h('2025-12-31T12', 999)]

  it('last 30 days: one bar per day, today last, each opening its hours', () => {
    const b = buckets(hours, { kind: 'recent' }, NOW)
    expect(b).toHaveLength(30)
    expect(b[0]!.key).toBe('2026-11-15')
    expect(b.at(-1)).toMatchObject({ key: '2026-12-14', label: '14', wh: 550, seconds: 7200, outputTokens: 1000, requests: 3, drill: { kind: 'day', day: '2026-12-14' } })
    expect(b.find((x) => x.key === '2026-11-30')!.wh).toBe(70)
  })

  it('12 months: one bar per month ending with this one; older records are not in it', () => {
    const b = buckets(hours, { kind: 'year' }, NOW)
    expect(b.map((x) => x.key)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(b.at(-1)).toMatchObject({ label: 'Dec', title: 'December 2026', wh: 650, drill: { kind: 'month', month: '2026-12' } })
    expect(b.at(-2)!.wh).toBe(70)
  })

  it('a month has as many days as it has; a day 24 hours that open nothing', () => {
    expect(buckets(hours, { kind: 'month', month: '2026-02' }, NOW)).toHaveLength(28)
    const dec = buckets(hours, { kind: 'month', month: '2026-12' }, NOW)
    expect(dec).toHaveLength(31)
    expect(dec[0]!.wh).toBe(100)
    const day = buckets(hours, { kind: 'day', day: '2026-12-14' }, NOW)
    expect(day).toHaveLength(24)
    expect(day[9]).toMatchObject({ label: '09', title: '09:00-10:00', wh: 350, drill: null })
    expect(day[23]!.title).toBe('23:00-00:00')
  })

  it('titles, the way back up, and stepping without going past today', () => {
    expect(viewTitle({ kind: 'month', month: '2026-12' })).toBe('December 2026')
    expect(viewTitle({ kind: 'day', day: '2026-12-14' })).toBe('Monday, 14 December 2026')
    expect(parents({ kind: 'day', day: '2026-12-14' })).toEqual([{ kind: 'year' }, { kind: 'month', month: '2026-12' }])
    expect(parents({ kind: 'day', day: '2026-12-14' }, 'recent')).toEqual([{ kind: 'recent' }])
    expect(step({ kind: 'day', day: '2026-12-01' }, -1, NOW)).toEqual({ kind: 'day', day: '2026-11-30' })
    expect(step({ kind: 'day', day: '2026-12-14' }, 1, NOW)).toBeNull()
    expect(step({ kind: 'month', month: '2026-01' }, -1, NOW)).toEqual({ kind: 'month', month: '2025-12' })
    expect(step({ kind: 'month', month: '2026-12' }, 1, NOW)).toBeNull()
    expect(step({ kind: 'recent' }, -1, NOW)).toBeNull()
  })

  it('makes round y-axis scales', () => {
    expect(niceScale(0)).toEqual({ top: 1, ticks: [0, 0.25, 0.5, 0.75, 1] })
    expect(niceScale(3.7)).toEqual({ top: 4, ticks: [0, 1, 2, 3, 4] })
    expect(niceScale(0.83)).toEqual({ top: 1, ticks: [0, 0.25, 0.5, 0.75, 1] })
    expect(niceScale(1234)).toEqual({ top: 1500, ticks: [0, 500, 1000, 1500] })
    expect(niceScale(10)).toEqual({ top: 10, ticks: [0, 2.5, 5, 7.5, 10] })
    expect(niceScale(0.0042).top).toBeCloseTo(0.005)
  })

  it('metrics and average power', () => {
    const b = buckets(hours, { kind: 'day', day: '2026-12-14' }, NOW)[9]!
    expect(metricValue(b, 'energy', 0.3)).toBeCloseTo(0.35)
    expect(metricValue(b, 'cost', 0.3)).toBeCloseTo(0.105)
    expect(metricValue(b, 'tokens', 0.3)).toBe(1000)
    expect(metricValue(b, 'time', 0.3)).toBe(1)
    expect(avgWatts(b)).toBe(350)
    expect(avgWatts(buckets(hours, { kind: 'day', day: '2026-12-14' }, NOW)[0]!)).toBeNull()
  })
})
