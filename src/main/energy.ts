import type { EnergyPeriod, EnergySummary, GpuSample } from '@shared/ipc'
import type { EnergyHour, Settings } from '@shared/settings'

const MAX_HOURS = 400 * 24
const MAX_GAP_S = 5
const MIN_TOKENS_FOR_RATE = 10_000

/** Local-time hour key, "YYYY-MM-DDTHH". */
export function hourKey(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`
}

const EMPTY = (hour: string): EnergyHour => ({ hour, gpuWh: 0, restWh: 0, seconds: 0, promptTokens: 0, outputTokens: 0, requests: 0 })

/** Adds b's counts to a, by hour; keeps the newest MAX_HOURS hours, sorted. */
export function mergeHours(a: EnergyHour[], b: EnergyHour[]): EnergyHour[] {
  const map = new Map(a.map((h) => [h.hour, { ...h }]))
  for (const h of b) {
    const cur = map.get(h.hour) ?? EMPTY(h.hour)
    map.set(h.hour, {
      hour: h.hour,
      gpuWh: cur.gpuWh + h.gpuWh,
      restWh: cur.restWh + h.restWh,
      seconds: cur.seconds + h.seconds,
      promptTokens: cur.promptTokens + h.promptTokens,
      outputTokens: cur.outputTokens + h.outputTokens,
      requests: cur.requests + h.requests
    })
  }
  return [...map.values()].sort((x, y) => (x.hour < y.hour ? -1 : 1)).slice(-MAX_HOURS)
}

export interface Prices {
  pricePerKwh: number
  currency: string
  apiInputPerM: number
  apiOutputPerM: number
}

export function summarize(hours: EnergyHour[], now: Date, prices: Prices, liveWatts: number | null): EnergySummary {
  const day = (d: Date): string => hourKey(d).slice(0, 10)
  const today = day(now)
  const weekStart = new Date(now)
  weekStart.setDate(now.getDate() - 6)
  const month = today.slice(0, 7)

  const period = (label: string, keep: (h: EnergyHour) => boolean): EnergyPeriod => {
    const hs = hours.filter(keep)
    const wh = hs.reduce((s, h) => s + h.gpuWh + h.restWh, 0)
    const promptTokens = hs.reduce((s, h) => s + h.promptTokens, 0)
    const outputTokens = hs.reduce((s, h) => s + h.outputTokens, 0)
    return {
      label,
      kwh: wh / 1000,
      cost: (wh / 1000) * prices.pricePerKwh,
      hours: hs.reduce((s, h) => s + h.seconds, 0) / 3600,
      promptTokens,
      outputTokens,
      apiCost: (promptTokens / 1e6) * prices.apiInputPerM + (outputTokens / 1e6) * prices.apiOutputPerM
    }
  }

  const all = period('All time', () => true)
  return {
    currency: prices.currency,
    periods: [
      period('Today', (h) => h.hour.startsWith(today)),
      period('Last 7 days', (h) => h.hour.slice(0, 10) >= day(weekStart)),
      period('This month', (h) => h.hour.startsWith(month)),
      all
    ],
    // Idle time dominates until real work has been done; a figure from a handful of tokens means nothing.
    whPerMillion: all.outputTokens >= MIN_TOKENS_FOR_RATE ? ((all.kwh * 1000) / all.outputTokens) * 1e6 : null,
    liveWatts
  }
}

interface Totals {
  requests: number
  prompt: number
  written: number
}

/**
 * Change since the last reading. Basalt keeps lifetime totals per config, so a smaller number is not a fresh
 * count to add whole (that booked a profile's lifetime tokens at once): it becomes the new baseline.
 */
export function totalsDelta(prev: Totals | null, cur: Totals): Totals {
  if (!prev) return { requests: 0, prompt: 0, written: 0 }
  const d = (a: number, b: number): number => (b >= a ? b - a : 0)
  return { requests: d(prev.requests, cur.requests), prompt: d(prev.prompt, cur.prompt), written: d(prev.written, cur.written) }
}

export interface MeterDeps {
  getSettings(): Settings
  saveHours(hours: EnergyHour[]): Promise<void>
  /**
   * The running server's port, API key and GPU, or null when Basalt is not running. `source` names what
   * serves (profile and port): its totals are counted from a new baseline whenever it changes.
   */
  running(): { port: number; apiKey: string | null; gpu: number; source: string } | null
}

/**
 * Integrates GPU power over the time Basalt runs, plus a fixed rest-of-system wattage, and counts
 * tokens from Basalt's /metrics totals. Accumulates per hour in memory and writes to the settings
 * file once a minute and on exit. Note: whatever else uses the same GPU is counted too.
 */
export class EnergyMeter {
  private pending: EnergyHour[] = []
  private lastSampleAt: number | null = null
  private lastTotals: Totals | null = null
  private lastSource: string | null = null
  private liveWatts: number | null = null
  private timers: NodeJS.Timeout[] = []

  constructor(private readonly deps: MeterDeps) {}

  start(): void {
    this.timers.push(setInterval(() => void this.pollTokens(), 10_000))
    this.timers.push(setInterval(() => void this.flush(), 60_000))
  }

  async dispose(): Promise<void> {
    for (const t of this.timers) clearInterval(t)
    await this.pollTokens()
    await this.flush()
  }

  onGpuSamples(samples: GpuSample[]): void {
    const run = this.deps.running()
    const now = samples[0]?.t ?? Date.now()
    if (!run) {
      this.lastSampleAt = null
      this.liveWatts = null
      return
    }
    const card = samples.find((s) => s.index === run.gpu) ?? samples[0]
    const dt = this.lastSampleAt === null ? 0 : Math.min((now - this.lastSampleAt) / 1000, MAX_GAP_S)
    this.lastSampleAt = now
    if (!card || card.powerW === null) return
    const rest = this.deps.getSettings().energy.restWatts
    this.liveWatts = card.powerW + rest
    if (dt <= 0) return
    this.add({ ...EMPTY(hourKey(new Date(now))), gpuWh: (card.powerW * dt) / 3600, restWh: (rest * dt) / 3600, seconds: dt })
  }

  summary(): EnergySummary {
    const s = this.deps.getSettings()
    return summarize(mergeHours(s.energyHours, this.pending), new Date(), s.energy, this.liveWatts)
  }

  /** The hourly records from `since` (an hour, day or month key) on, including what is not yet written. */
  hours(since: string): EnergyHour[] {
    return mergeHours(this.deps.getSettings().energyHours, this.pending).filter((h) => h.hour >= since)
  }

  /** Forgets what is not yet written (after the user resets the history). */
  clearPending(): void {
    this.pending = []
  }

  private add(h: EnergyHour): void {
    this.pending = mergeHours(this.pending, [h])
  }

  private async pollTokens(): Promise<void> {
    const run = this.deps.running()
    if (!run) {
      this.lastTotals = null
      this.lastSource = null
      return
    }
    // Another profile (each has its own lifetime totals), even on the same port: a new baseline.
    if (run.source !== this.lastSource) {
      this.lastTotals = null
      this.lastSource = run.source
    }
    try {
      const res = await fetch(`http://127.0.0.1:${run.port}/metrics`, {
        signal: AbortSignal.timeout(3000),
        headers: run.apiKey ? { Authorization: `Bearer ${run.apiKey}` } : {}
      })
      const totals = ((await res.json()) as { totals?: Totals }).totals
      if (!totals || typeof totals.written !== 'number') return
      const d = totalsDelta(this.lastTotals, totals)
      this.lastTotals = { requests: totals.requests, prompt: totals.prompt, written: totals.written }
      if (d.requests || d.prompt || d.written) {
        this.add({ ...EMPTY(hourKey(new Date())), requests: d.requests, promptTokens: d.prompt, outputTokens: d.written })
      }
    } catch {
      // The server is busy starting or stopping; the next poll catches up.
    }
  }

  private async flush(): Promise<void> {
    if (!this.pending.length) return
    const batch = this.pending
    this.pending = []
    await this.deps.saveHours(batch)
  }
}
