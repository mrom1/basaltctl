import type { EnergyHour } from './settings'

// What the Energy page's chart shows: the hourly records grouped into months, days or hours, and a y-axis
// scale with round numbers. Keys are local time, as the records: "YYYY-MM", "YYYY-MM-DD", "YYYY-MM-DDTHH".

export type View =
  | { kind: 'recent' } // the last 30 days
  | { kind: 'year' } // the last 12 months
  | { kind: 'month'; month: string }
  | { kind: 'day'; day: string }

export interface Bucket {
  key: string
  /** Short label under the bar, e.g. "14", "Dec", "09". */
  label: string
  /** Long name, e.g. "Mon 14 Dec 2026", "December 2026", "09:00-10:00". */
  title: string
  gpuWh: number
  cpuWh: number
  /** gpuWh + cpuWh. */
  wh: number
  seconds: number
  busySeconds: number
  promptTokens: number
  cachedTokens: number
  outputTokens: number
  requests: number
  /** A click shows this view (a month's days, a day's hours); null for hours. */
  drill: View | null
}

export type Metric = 'energy' | 'cost' | 'tokens' | 'time'

const pad = (n: number): string => String(n).padStart(2, '0')
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const monthKey = (d: Date): string => dayKey(d).slice(0, 7)
const parseDay = (key: string): Date => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)) || 1)

const fmt = (d: Date, opts: Intl.DateTimeFormatOptions): string => d.toLocaleDateString('en-GB', opts)

function bucket(key: string, label: string, title: string, hours: EnergyHour[], drill: View | null): Bucket {
  const b: Bucket = { key, label, title, gpuWh: 0, cpuWh: 0, wh: 0, seconds: 0, busySeconds: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, requests: 0, drill }
  for (const h of hours) {
    b.gpuWh += h.gpuWh
    b.cpuWh += h.cpuWh
    b.wh += h.gpuWh + h.cpuWh
    b.seconds += h.seconds
    b.busySeconds += h.busySeconds
    b.promptTokens += h.promptTokens
    b.cachedTokens += h.cachedTokens
    b.outputTokens += h.outputTokens
    b.requests += h.requests
  }
  return b
}

/** Records grouped by a key prefix (month "YYYY-MM", day "YYYY-MM-DD", hour). */
function byPrefix(hours: EnergyHour[], length: number): Map<string, EnergyHour[]> {
  const map = new Map<string, EnergyHour[]>()
  for (const h of hours) {
    const k = h.hour.slice(0, length)
    const list = map.get(k)
    if (list) list.push(h)
    else map.set(k, [h])
  }
  return map
}

function dayBuckets(hours: EnergyHour[], days: Date[]): Bucket[] {
  const groups = byPrefix(hours, 10)
  return days.map((d) => {
    const key = dayKey(d)
    return bucket(key, String(d.getDate()), fmt(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }), groups.get(key) ?? [], { kind: 'day', day: key })
  })
}

export function buckets(hours: EnergyHour[], view: View, now: Date): Bucket[] {
  if (view.kind === 'recent') {
    const days = Array.from({ length: 30 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29 + i))
    return dayBuckets(hours, days)
  }
  if (view.kind === 'month') {
    const first = parseDay(view.month)
    const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
    return dayBuckets(hours, Array.from({ length: count }, (_, i) => new Date(first.getFullYear(), first.getMonth(), i + 1)))
  }
  if (view.kind === 'year') {
    const groups = byPrefix(hours, 7)
    return Array.from({ length: 12 }, (_, i) => {
      const d = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1)
      const key = monthKey(d)
      return bucket(key, fmt(d, { month: 'short' }), fmt(d, { month: 'long', year: 'numeric' }), groups.get(key) ?? [], { kind: 'month', month: key })
    })
  }
  const groups = byPrefix(hours, 13)
  return Array.from({ length: 24 }, (_, h) => {
    const key = `${view.day}T${pad(h)}`
    return bucket(key, pad(h), `${pad(h)}:00-${pad((h + 1) % 24)}:00`, groups.get(key) ?? [], null)
  })
}

/** The first record key a view needs, to fetch no more than that. */
export function sinceKey(view: View, now: Date): string {
  if (view.kind === 'recent') return dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29))
  if (view.kind === 'year') return monthKey(new Date(now.getFullYear(), now.getMonth() - 11, 1))
  return view.kind === 'month' ? view.month : view.day
}

export function viewTitle(view: View): string {
  if (view.kind === 'recent') return 'Last 30 days'
  if (view.kind === 'year') return 'Last 12 months'
  if (view.kind === 'month') return fmt(parseDay(view.month), { month: 'long', year: 'numeric' })
  return fmt(parseDay(view.day), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

/** The way back up: a day sits in its month, a month in the 12 months; a day opened from the 30 days goes back there. */
export function parents(view: View, origin: 'recent' | 'year' = 'year'): View[] {
  if (view.kind === 'day') return origin === 'recent' ? [{ kind: 'recent' }] : [{ kind: 'year' }, { kind: 'month', month: view.day.slice(0, 7) }]
  if (view.kind === 'month') return [{ kind: 'year' }]
  return []
}

/** The previous or next day or month; null for the rolling views or past today. */
export function step(view: View, dir: -1 | 1, now: Date): View | null {
  if (view.kind === 'day') {
    const d = parseDay(view.day)
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + dir)
    return dayKey(next) > dayKey(now) ? null : { kind: 'day', day: dayKey(next) }
  }
  if (view.kind === 'month') {
    const d = parseDay(view.month)
    const next = new Date(d.getFullYear(), d.getMonth() + dir, 1)
    return monthKey(next) > monthKey(now) ? null : { kind: 'month', month: monthKey(next) }
  }
  return null
}

/** A y-axis: a round top value at or above max and the ticks from 0 to it (1, 2, 2.5 or 5 times a power of ten). */
export function niceScale(max: number, ticks = 4): { top: number; ticks: number[] } {
  if (!(max > 0)) return { top: 1, ticks: [0, 0.25, 0.5, 0.75, 1] }
  const raw = max / ticks
  const pow = 10 ** Math.floor(Math.log10(raw))
  const unit = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw - 1e-12) ?? 10 * pow
  const count = Math.max(1, Math.ceil(max / unit - 1e-9))
  return { top: unit * count, ticks: Array.from({ length: count + 1 }, (_, i) => Number((unit * i).toPrecision(12))) }
}

export function metricValue(b: Bucket, metric: Metric, pricePerKwh: number): number {
  if (metric === 'energy') return b.wh / 1000
  if (metric === 'cost') return (b.wh / 1000) * pricePerKwh
  if (metric === 'tokens') return b.outputTokens
  return b.seconds / 3600
}

/** Average draw while Basalt ran, W; null when it did not run. */
export const avgWatts = (b: Bucket): number | null => (b.seconds > 0 ? b.wh / (b.seconds / 3600) : null)
