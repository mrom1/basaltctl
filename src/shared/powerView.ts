import type { PowerMinute } from './ipc'

export type RangeHours = 6 | 24 | 48

const pad = (n: number): string => String(n).padStart(2, '0')
/** A number rounded to 1 decimal, written without a trailing '.0'. */
const round1 = (n: number): string => String(Math.round(n * 10) / 10)

/** Splits minutes into runs without gaps: a new run starts where a minute is more than 2 minutes after the previous one. */
export function segments(minutes: readonly PowerMinute[]): PowerMinute[][] {
  const runs: PowerMinute[][] = []
  let run: PowerMinute[] = []
  for (const m of minutes) {
    if (run.length > 0 && m.t - run[run.length - 1]!.t > 120_000) {
      runs.push(run)
      run = []
    }
    run.push(m)
  }
  if (run.length > 0) runs.push(run)
  return runs
}

/** An SVG path for one series over one run: 'M x y' then 'L x y' per point, x at the middle of the minute
 * (t + 30 s); a null value ends the current subpath and the next non-null value starts a new 'M'. Numbers
 * rounded to 1 decimal. '' when no point has a value. */
export function linePath(run: readonly PowerMinute[], value: (m: PowerMinute) => number | null, x: (t: number) => number, y: (v: number) => number): string {
  const parts: string[] = []
  let open = false
  for (const m of run) {
    const v = value(m)
    if (v === null) {
      open = false
      continue
    }
    parts.push(`${open ? 'L' : 'M'} ${round1(x(m.t + 30_000))} ${round1(y(v))}`)
    open = true
  }
  return parts.join(' ')
}

/** X-axis ticks at whole local hours between start and end (inclusive of start's next whole hour), every
 * 1 h for range 6, 3 h for 24, 6 h for 48 (hours divisible by the step); label 'HH:00', except a tick at
 * 00:00 labelled with the short weekday in en-GB ('Tue'). */
export function timeTicks(start: number, end: number, range: RangeHours): { t: number; label: string }[] {
  const step = range === 6 ? 1 : range === 24 ? 3 : 6
  const ticks: { t: number; label: string }[] = []
  const d = new Date(start)
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 1)
  while (d.getTime() <= end) {
    const hour = d.getHours()
    if (hour % step === 0) {
      ticks.push({ t: d.getTime(), label: hour === 0 ? d.toLocaleDateString('en-GB', { weekday: 'short' }) : `${pad(hour)}:00` })
    }
    d.setHours(d.getHours() + 1)
  }
  return ticks
}

/** Stretches where a request was running: consecutive minutes (at most 2 minutes apart) with busy >= 0.5
 * merged into [first.t, last.t + 60_000]. */
export function busyBands(minutes: readonly PowerMinute[]): [number, number][] {
  const bands: [number, number][] = []
  let first: number | null = null
  let last = 0
  let prev: PowerMinute | null = null
  for (const m of minutes) {
    if (m.busy >= 0.5) {
      if (prev !== null && prev.busy >= 0.5 && m.t - prev.t <= 120_000) {
        last = m.t
      } else {
        if (first !== null) bands.push([first, last + 60_000])
        first = m.t
        last = m.t
      }
    }
    prev = m
  }
  if (first !== null) bands.push([first, last + 60_000])
  return bands
}

/** The minute whose middle (t + 30 s) is nearest to t, or null when none is within 2 minutes. */
export function nearest(minutes: readonly PowerMinute[], t: number): PowerMinute | null {
  let best: PowerMinute | null = null
  let bestDist = Infinity
  for (const m of minutes) {
    const dist = Math.abs(m.t + 30_000 - t)
    if (dist < bestDist) {
      bestDist = dist
      best = m
    }
  }
  return best !== null && bestDist <= 120_000 ? best : null
}

/** The largest GPU or CPU value (not their sum), 0 for no minutes; the y-axis top comes from niceScale(powerTop(...)). */
export function powerTop(minutes: readonly PowerMinute[]): number {
  let top = 0
  for (const m of minutes) {
    if (m.gpuW > top) top = m.gpuW
    if (m.cpuW !== null && m.cpuW > top) top = m.cpuW
  }
  return top
}