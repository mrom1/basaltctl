import type { EnergyPeriod, EnergySummary, GpuSample, PowerMinute } from '@shared/ipc'
import type { EnergyHour, Settings } from '@shared/settings'

const MAX_HOURS = 400 * 24
const MAX_GAP_S = 5
const MIN_TOKENS_FOR_RATE = 10_000

/** Local-time hour key, "YYYY-MM-DDTHH". */
export function hourKey(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`
}

const EMPTY = (hour: string): EnergyHour => ({ hour, gpuWh: 0, cpuWh: 0, cpuSeconds: 0, seconds: 0, busySeconds: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, requests: 0, cacheTracked: false })

/** Adds b's counts to a, by hour; keeps the newest MAX_HOURS hours, sorted. */
export function mergeHours(a: EnergyHour[], b: EnergyHour[]): EnergyHour[] {
  const map = new Map(a.map((h) => [h.hour, { ...h }]))
  for (const h of b) {
    const cur = map.get(h.hour) ?? EMPTY(h.hour)
    map.set(h.hour, {
      hour: h.hour,
      gpuWh: cur.gpuWh + h.gpuWh,
      cpuWh: cur.cpuWh + h.cpuWh,
      cpuSeconds: cur.cpuSeconds + h.cpuSeconds,
      seconds: cur.seconds + h.seconds,
      busySeconds: cur.busySeconds + h.busySeconds,
      promptTokens: cur.promptTokens + h.promptTokens,
      cachedTokens: cur.cachedTokens + h.cachedTokens,
      outputTokens: cur.outputTokens + h.outputTokens,
      requests: cur.requests + h.requests,
      cacheTracked: cur.cacheTracked || h.cacheTracked
    })
  }
  return [...map.values()].sort((x, y) => (x.hour < y.hour ? -1 : 1)).slice(-MAX_HOURS)
}

export function summarize(
  hours: EnergyHour[],
  now: Date,
  prices: { pricePerKwh: number; currencyCode: string },
  liveWatts: number | null,
  liveCpuWatts: number | null
): EnergySummary {
  const day = (d: Date): string => hourKey(d).slice(0, 10)
  const today = day(now)
  const weekStart = new Date(now)
  weekStart.setDate(now.getDate() - 6)
  const month = today.slice(0, 7)

  const period = (label: string, keep: (h: EnergyHour) => boolean): EnergyPeriod => {
    const hs = hours.filter(keep)
    const gpuWh = hs.reduce((s, h) => s + h.gpuWh, 0)
    const cpuWh = hs.reduce((s, h) => s + h.cpuWh, 0)
    const kwh = gpuWh / 1000 + cpuWh / 1000
    return {
      label,
      gpuKwh: gpuWh / 1000,
      cpuKwh: cpuWh / 1000,
      kwh,
      cost: kwh * prices.pricePerKwh,
      hours: hs.reduce((s, h) => s + h.seconds, 0) / 3600,
      busyHours: hs.reduce((s, h) => s + h.busySeconds, 0) / 3600,
      cpuHours: hs.reduce((s, h) => s + h.cpuSeconds, 0) / 3600,
      promptTokens: hs.reduce((s, h) => s + h.promptTokens, 0),
      cachedTokens: hs.reduce((s, h) => s + h.cachedTokens, 0),
      outputTokens: hs.reduce((s, h) => s + h.outputTokens, 0),
      requests: hs.reduce((s, h) => s + h.requests, 0),
      cacheComplete: hs.every((h) => h.promptTokens === 0 || h.cacheTracked)
    }
  }

  const all = period('All time', () => true)
  return {
    currency: prices.currencyCode,
    periods: [
      period('Today', (h) => h.hour.startsWith(today)),
      period('Last 7 days', (h) => h.hour.slice(0, 10) >= day(weekStart)),
      period('This month', (h) => h.hour.startsWith(month)),
      all
    ],
    // Idle time dominates until real work has been done; a figure from a handful of tokens means nothing.
    whPerMillion: all.outputTokens >= MIN_TOKENS_FOR_RATE ? ((all.kwh * 1000) / all.outputTokens) * 1e6 : null,
    liveWatts,
    liveCpuWatts
  }
}

interface Totals {
  requests: number
  prompt: number
  reused: number
  written: number
}

/**
 * Change since the last reading. Basalt keeps lifetime totals per config, so a smaller number is not a fresh
 * count to add whole (that booked a profile's lifetime tokens at once): it becomes the new baseline.
 */
export function totalsDelta(prev: Totals | null, cur: Totals): Totals {
  if (!prev) return { requests: 0, prompt: 0, reused: 0, written: 0 }
  const d = (a: number, b: number): number => (b >= a ? b - a : 0)
  return { requests: d(prev.requests, cur.requests), prompt: d(prev.prompt, cur.prompt), reused: d(prev.reused, cur.reused), written: d(prev.written, cur.written) }
}

/** How much minute-by-minute power history is kept: the power chart's two days. */
export const MINUTES_KEPT = 48 * 60

/**
 * Power by the minute while Basalt runs, for the chart of the last two days: average GPU and CPU watts and the share
 * of the minute a request was running. Minutes without Basalt have no entry.
 */
export class PowerMinutes {
  private done: PowerMinute[] = []
  private cur: { t: number; seconds: number; gpuWs: number; cpuWs: number; cpuSeconds: number; busySeconds: number } | null = null
  /** Counts the changes to the finished minutes, so the file is written only after one. */
  changes = 0

  /** Minutes read from disk go before the ones recorded since. */
  prepend(saved: PowerMinute[]): void {
    const first = this.done[0]?.t ?? this.cur?.t ?? Infinity
    this.done = [...saved.filter((m) => m.t < first), ...this.done].slice(-MINUTES_KEPT)
    this.changes++
  }

  /** dt seconds ending at `now` (epoch ms), booked to the minute `now` falls in. */
  add(now: number, dt: number, gpuW: number, cpuW: number | null, busy: boolean): void {
    const t = Math.floor(now / 60_000) * 60_000
    if (this.cur && this.cur.t !== t) this.close()
    this.cur ??= { t, seconds: 0, gpuWs: 0, cpuWs: 0, cpuSeconds: 0, busySeconds: 0 }
    this.cur.seconds += dt
    this.cur.gpuWs += gpuW * dt
    if (cpuW !== null) {
      this.cur.cpuWs += cpuW * dt
      this.cur.cpuSeconds += dt
    }
    if (busy) this.cur.busySeconds += dt
  }

  /** The kept minutes from `since` (epoch ms) on, the current one included. */
  list(since: number): PowerMinute[] {
    const all = this.cur ? [...this.done, PowerMinutes.average(this.cur)] : this.done
    return all.filter((m) => m.t >= since)
  }

  /** The finished minutes, to write to disk. */
  finished(): PowerMinute[] {
    return this.done
  }

  clear(): void {
    this.done = []
    this.cur = null
    this.changes++
  }

  private close(): void {
    if (!this.cur) return
    this.done.push(PowerMinutes.average(this.cur))
    if (this.done.length > MINUTES_KEPT) this.done = this.done.slice(-MINUTES_KEPT)
    this.cur = null
    this.changes++
  }

  private static average(c: { t: number; seconds: number; gpuWs: number; cpuWs: number; cpuSeconds: number; busySeconds: number }): PowerMinute {
    return {
      t: c.t,
      gpuW: c.gpuWs / c.seconds,
      cpuW: c.cpuSeconds > 0 ? c.cpuWs / c.cpuSeconds : null,
      busy: c.busySeconds / c.seconds
    }
  }
}

export interface MeterDeps {
  getSettings(): Settings
  saveHours(hours: EnergyHour[]): Promise<void>
  /** The minute-by-minute power history kept on disk (MINUTES_KEPT at most); optional so tests can leave it out. */
  loadMinutes?(): Promise<PowerMinute[]>
  saveMinutes?(minutes: PowerMinute[]): Promise<void>
  /**
   * The running server's port, API key and GPU, or null when Basalt is not running. `source` names what
   * serves (profile and port): its totals are counted from a new baseline whenever it changes.
   */
  running(): { port: number; apiKey: string | null; gpu: number; source: string } | null
}

/** A CPU reading older than this is not booked: the sensor service stopped or is gone. */
const CPU_FRESH_MS = 3000

/**
 * Integrates GPU power, and CPU package power when the sensor service runs, over the time Basalt runs, and
 * counts tokens from Basalt's /metrics totals. Accumulates per hour in memory and writes to the settings
 * file once a minute and on exit. Note: whatever else uses the same GPU and CPU is counted too.
 */
export class EnergyMeter {
  private pending: EnergyHour[] = []
  private lastSampleAt: number | null = null
  private lastTotals: Totals | null = null
  private lastSource: string | null = null
  private liveWatts: number | null = null
  private cpuWatts: number | null = null
  private cpuAt = 0
  private busy = false
  private readonly minutes = new PowerMinutes()
  private minutesSaved = 0
  private timers: NodeJS.Timeout[] = []

  constructor(private readonly deps: MeterDeps) {}

  start(): void {
    void this.deps.loadMinutes?.().then(
      (saved) => this.minutes.prepend(saved),
      () => {}
    )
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
      this.busy = false
      return
    }
    const card = samples.find((s) => s.index === run.gpu) ?? samples[0]
    const dt = this.lastSampleAt === null ? 0 : Math.min((now - this.lastSampleAt) / 1000, MAX_GAP_S)
    this.lastSampleAt = now
    if (!card || card.powerW === null) return
    this.liveWatts = card.powerW
    if (dt <= 0) return
    const cpu = this.liveCpuWatts(now)
    this.add({
      ...EMPTY(hourKey(new Date(now))),
      gpuWh: (card.powerW * dt) / 3600,
      cpuWh: cpu === null ? 0 : (cpu * dt) / 3600,
      cpuSeconds: cpu === null ? 0 : dt,
      seconds: dt,
      busySeconds: this.busy ? dt : 0
    })
    this.minutes.add(now, dt, card.powerW, cpu, this.busy)
  }

  /** Power by the minute from `since` (epoch ms) on, for the chart of the last two days. */
  power(since: number): PowerMinute[] {
    return this.minutes.list(since)
  }

  /** CPU power from the sensor service (package, plus memory where the CPU reports it), W; null without a reading. */
  onCpuWatts(watts: number | null, t: number): void {
    this.cpuWatts = watts
    this.cpuAt = t
  }

  private liveCpuWatts(now: number): number | null {
    return this.cpuWatts !== null && Math.abs(now - this.cpuAt) <= CPU_FRESH_MS ? this.cpuWatts : null
  }

  summary(): EnergySummary {
    const s = this.deps.getSettings()
    return summarize(mergeHours(s.energyHours, this.pending), new Date(), s.energy, this.liveWatts, this.liveWatts === null ? null : this.liveCpuWatts(Date.now()))
  }

  /** The hourly records from `since` (an hour, day or month key) on, including what is not yet written. */
  hours(since: string): EnergyHour[] {
    return mergeHours(this.deps.getSettings().energyHours, this.pending).filter((h) => h.hour >= since)
  }

  /** Forgets what is not yet written (after the user resets the history). */
  clearPending(): void {
    this.pending = []
    this.minutes.clear()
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
      const body = (await res.json()) as { totals?: Totals; live?: { slots?: { active?: unknown } } }
      const totals = body.totals
      if (!totals || typeof totals.written !== 'number') return
      const active = typeof body.live?.slots?.active === 'number' ? body.live.slots.active : undefined
      const d = totalsDelta(this.lastTotals, { requests: totals.requests, prompt: totals.prompt, reused: totals.reused ?? 0, written: totals.written })
      this.lastTotals = { requests: totals.requests, prompt: totals.prompt, reused: totals.reused ?? 0, written: totals.written }
      this.busy = (active ?? 0) > 0 || d.written > 0
      if (d.requests || d.prompt || d.reused || d.written) {
        this.add({
          ...EMPTY(hourKey(new Date())),
          requests: d.requests,
          promptTokens: d.prompt,
          cachedTokens: d.reused,
          outputTokens: d.written,
          cacheTracked: typeof totals.reused === 'number'
        })
      }
    } catch {
      // The server is busy starting or stopping; the next poll catches up.
    }
  }

  private async flush(): Promise<void> {
    if (this.deps.saveMinutes && this.minutes.changes !== this.minutesSaved) {
      this.minutesSaved = this.minutes.changes
      await this.deps.saveMinutes([...this.minutes.finished()]).catch(() => {})
    }
    if (!this.pending.length) return
    const batch = this.pending
    this.pending = []
    await this.deps.saveHours(batch)
  }
}
