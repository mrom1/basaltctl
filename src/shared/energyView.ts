import type { EnergyHour } from './settings'
import { apiCostLocal, type ApiModel } from './apiPricing'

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
  cpuSeconds: number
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
  const b: Bucket = { key, label, title, gpuWh: 0, cpuWh: 0, cpuSeconds: 0, wh: 0, seconds: 0, busySeconds: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, requests: 0, drill }
  for (const h of hours) {
    b.gpuWh += h.gpuWh
    b.cpuWh += h.cpuWh
    b.cpuSeconds += h.cpuSeconds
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

export type SeriesKey = 'gpu' | 'cpu' | 'pc' | 'api' | 'working' | 'idle' | 'written'
export interface Segment { key: SeriesKey; value: number }
export interface MetricCtx { pricePerKwh: number; usdRate: number; api: ApiModel | null }
/** Display name of each series; 'api' is replaced by the model's name in the UI. */
export const SERIES: Record<SeriesKey, string> = { gpu: 'GPU', cpu: 'CPU', pc: 'This PC', api: 'API', working: 'Working', idle: 'Loaded, idle', written: 'Tokens written' }
/** stack: segments on top of each other, bottom first; group: bars side by side. */
export const METRIC_LAYOUT: Record<Metric, 'stack' | 'group'> = { energy: 'stack', cost: 'group', tokens: 'stack', time: 'stack' }

/** The values a bucket shows for a metric, in drawing order (bottom to top, or left to right); always every
 * series of the metric (value 0 when absent), so legends and colours stay stable. */
export function metricSegments(b: Bucket, metric: Metric, ctx: MetricCtx): Segment[] {
  if (metric === 'energy') return [{ key: 'gpu', value: b.gpuWh / 1000 }, { key: 'cpu', value: b.cpuWh / 1000 }]
  if (metric === 'cost') {
    const segs: Segment[] = [{ key: 'pc', value: (b.gpuWh + b.cpuWh) / 1000 * ctx.pricePerKwh }]
    if (ctx.api) segs.push({ key: 'api', value: apiCostLocal({ promptTokens: b.promptTokens, cachedTokens: b.cachedTokens, outputTokens: b.outputTokens }, ctx.api, ctx.usdRate) })
    return segs
  }
  if (metric === 'tokens') return [{ key: 'written', value: b.outputTokens }]
  return [{ key: 'working', value: b.busySeconds / 3600 }, { key: 'idle', value: Math.max(0, b.seconds - b.busySeconds) / 3600 }]
}

/** The sum for 'stack', the largest value for 'group' (0 for empty). */
export function bucketMax(segments: Segment[], layout: 'stack' | 'group'): number {
  if (segments.length === 0) return 0
  return layout === 'stack' ? segments.reduce((s, x) => s + x.value, 0) : Math.max(...segments.map((s) => s.value))
}

/** The x-axis label of each bucket, or null where none fits. A label needs ~28px (~44px for a 'D Mon' label). */
export function xLabels(buckets: Bucket[], view: View, widthPx: number, currentKey: string | null): (string | null)[] {
  const n = buckets.length
  const slot = widthPx / n
  if (view.kind === 'day') {
    const step = [1, 2, 3, 6].find((s) => s * slot >= 28) ?? 6
    return buckets.map((b) => (Number(b.key.slice(-2)) % step === 0 || b.key === currentKey ? b.label : null))
  }
  if (view.kind === 'year') {
    return buckets.map((b, i) => {
      const d = parseDay(b.key)
      return d.getMonth() === 0 || i === 0 ? `${b.label} ${String(d.getFullYear()).slice(-2)}` : b.label
    })
  }
  // Days: 'recent' or 'month'.
  if (slot >= 28) return buckets.map((b) => b.label)
  const keep: number[] = []
  buckets.forEach((b, i) => {
    const d = parseDay(b.key)
    if (i === 0 || d.getDay() === 1 || d.getDate() === 1) keep.push(i)
  })
  const kept: number[] = []
  for (const i of keep) {
    const prev = kept.at(-1)
    // A 'D Mon' label (first bucket or a 1st) needs ~44px, other labels ~28px.
    const wide = i === 0 || parseDay(buckets[i]!.key).getDate() === 1 || prev === 0 || (prev !== undefined && parseDay(buckets[prev]!.key).getDate() === 1)
    if (prev !== undefined && (i - prev) * slot < (wide ? 44 : 28)) {
      if (buckets[i]!.key === currentKey) kept.pop() // keep currentKey's label, drop its neighbour instead
      else continue
    }
    kept.push(i)
  }
  return buckets.map((b, i) => {
    if (!kept.includes(i)) return null
    const d = parseDay(b.key)
    return i === 0 || d.getDate() === 1 ? fmt(d, { day: 'numeric', month: 'short' }) : b.label
  })
}
