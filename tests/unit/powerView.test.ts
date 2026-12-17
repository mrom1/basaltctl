import { describe, expect, it } from 'vitest'
import { busyBands, downsample, linePath, minutesPerPoint, nearest, powerTop, segments, timeTicks } from '../../src/shared/powerView'
import type { PowerMinute } from '../../src/shared/ipc'

const m = (t: number, extra: Partial<PowerMinute> = {}): PowerMinute => ({ t, gpuW: 0, cpuW: null, busy: 0, ...extra })
const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime()
const HOUR = 3600_000
// Tuesday 15 Dec 2026, 09:20 local, so weekday labels are deterministic.
const BASE = new Date(2026, 11, 15, 9, 20).getTime()

describe('segments', () => {
  it('splits where a minute is more than 2 minutes after the previous one', () => {
    const runs = segments([m(0), m(60_000), m(120_000), m(600_000)])
    expect(runs).toHaveLength(2)
    expect(runs[0]!.map((p) => p.t)).toEqual([0, 60_000, 120_000])
    expect(runs[1]!.map((p) => p.t)).toEqual([600_000])
  })

  it('keeps minutes exactly 2 minutes apart in one run, splits one ms later', () => {
    expect(segments([m(0), m(120_000)])).toHaveLength(1)
    expect(segments([m(0), m(120_001)])).toHaveLength(2)
  })

  it('is empty for no minutes', () => {
    expect(segments([])).toEqual([])
  })
})

describe('linePath', () => {
  const x = (t: number): number => t / 60_000
  const y = (v: number): number => v

  it('is empty when every value is null', () => {
    expect(linePath([m(0), m(60_000)], () => null, x, y)).toBe('')
  })

  it('is empty for an empty run', () => {
    expect(linePath([], (p) => p.gpuW, x, y)).toBe('')
  })

  it('starts a new subpath after a null value', () => {
    const mins = [m(0, { cpuW: 10 }), m(60_000), m(120_000, { cpuW: 30 })]
    expect(linePath(mins, (p) => p.cpuW, x, y)).toBe('M 0.5 10 M 2.5 30')
  })

  it('joins consecutive points with L, at the middle of each minute', () => {
    const mins = [m(0, { gpuW: 5 }), m(60_000, { gpuW: 7 })]
    expect(linePath(mins, (p) => p.gpuW, x, y)).toBe('M 0.5 5 L 1.5 7')
  })

  it('rounds to 1 decimal and drops a trailing .0', () => {
    const mins = [m(0, { gpuW: 10 }), m(15_000, { gpuW: 10.25 })]
    expect(linePath(mins, (p) => p.gpuW, x, y)).toBe('M 0.5 10 L 0.8 10.3')
  })

  it('makes a lone point an M', () => {
    expect(linePath([m(0, { gpuW: 3 })], (p) => p.gpuW, x, y)).toBe('M 0.5 3')
  })
})

describe('timeTicks', () => {
  it('ticks every hour for a 6 h range, from the next whole hour after start', () => {
    const ticks = timeTicks(BASE, BASE + 6 * HOUR, 6)
    expect(ticks.map((k) => k.label)).toEqual(['10:00', '11:00', '12:00', '13:00', '14:00', '15:00'])
    expect(ticks.map((k) => k.t)).toEqual([10, 11, 12, 13, 14, 15].map((h) => at(15, h)))
  })

  it('ticks every 3 h for a 24 h range, with the weekday at midnight', () => {
    const ticks = timeTicks(BASE, BASE + 24 * HOUR, 24)
    expect(ticks.map((k) => k.label)).toEqual(['12:00', '15:00', '18:00', '21:00', 'Wed', '03:00', '06:00', '09:00'])
    expect(ticks[4]!.t).toBe(at(16, 0))
    expect(ticks[7]!.t).toBe(at(16, 9))
  })

  it('ticks every 6 h for a 48 h range, with the weekday at midnight', () => {
    const ticks = timeTicks(BASE, BASE + 48 * HOUR, 48)
    expect(ticks.map((k) => k.label)).toEqual(['12:00', '18:00', 'Wed', '06:00', '12:00', '18:00', 'Thu', '06:00'])
    expect(ticks[2]!.t).toBe(at(16, 0))
    expect(ticks[6]!.t).toBe(at(17, 0))
  })
})

describe('busyBands', () => {
  it('merges consecutive busy minutes and splits at a quiet minute', () => {
    const mins = [m(0, { busy: 0.6 }), m(60_000, { busy: 0.9 }), m(120_000, { busy: 0.1 }), m(180_000, { busy: 0.7 })]
    expect(busyBands(mins)).toEqual([[0, 120_000], [180_000, 240_000]])
  })

  it('splits where busy minutes are more than 2 minutes apart', () => {
    const mins = [m(0, { busy: 0.8 }), m(180_000, { busy: 0.8 })]
    expect(busyBands(mins)).toEqual([[0, 60_000], [180_000, 240_000]])
  })

  it('counts busy of exactly 0.5 and ignores quieter minutes', () => {
    expect(busyBands([m(0, { busy: 0.5 })])).toEqual([[0, 60_000]])
    expect(busyBands([m(0, { busy: 0.49 }), m(60_000, { busy: 0.2 })])).toEqual([])
  })

  it('is empty for no minutes', () => {
    expect(busyBands([])).toEqual([])
  })
})

describe('nearest', () => {
  it('picks the minute whose middle is closest', () => {
    const mins = [m(0), m(60_000)]
    expect(nearest(mins, 80_000)?.t).toBe(60_000)
  })

  it('is null when nothing is within 2 minutes', () => {
    expect(nearest([m(0)], 5 * 60_000)).toBeNull()
  })

  it('counts exactly 2 minutes as within', () => {
    // The middle of m(0) is at 30 s; t = 150 s is exactly 2 minutes away.
    expect(nearest([m(0)], 150_000)?.t).toBe(0)
  })

  it('is null for no minutes', () => {
    expect(nearest([], 0)).toBeNull()
  })
})

describe('powerTop', () => {
  it('is 0 for no minutes', () => {
    expect(powerTop([])).toBe(0)
  })

  it('takes the largest GPU or CPU value, not their sum', () => {
    const mins = [m(0, { gpuW: 100, cpuW: 150 }), m(60_000, { gpuW: 90, cpuW: 10 })]
    expect(powerTop(mins)).toBe(150)
  })

  it('skips minutes without a CPU reading', () => {
    expect(powerTop([m(0, { gpuW: 40 })])).toBe(40)
  })
})
describe('downsample', () => {
  const m = (min: number, gpuW: number, cpuW: number | null, busy = 0): PowerMinute => ({ t: min * 60_000, gpuW, cpuW, busy })

  it('averages whole spans of minutes and centres each point in its span', () => {
    const out = downsample([m(0, 100, null), m(1, 300, 50, 1), m(2, 10, 20), m(5, 40, null)], 2)
    expect(out).toEqual([
      { t: 30_000, gpuW: 200, cpuW: 50, busy: 0.5 },
      { t: 2 * 60_000 + 30_000, gpuW: 10, cpuW: 20, busy: 0 },
      { t: 4 * 60_000 + 30_000, gpuW: 40, cpuW: null, busy: 0 }
    ])
  })

  it('leaves minutes alone at one minute per point', () => {
    const list = [m(0, 1, null), m(1, 2, 3)]
    expect(downsample(list, 1)).toEqual(list)
    expect(minutesPerPoint(6)).toBe(1)
    expect(minutesPerPoint(48)).toBe(4)
  })
})
