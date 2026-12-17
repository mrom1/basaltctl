import { useEffect, useRef, useState } from 'react'
import { busyBands, downsample, linePath, minutesPerPoint, nearest, powerTop, segments, timeTicks, type RangeHours } from '@shared/powerView'
import { niceScale } from '@shared/energyView'
import type { PowerMinute } from '@shared/ipc'
import { Section, Tabs } from '../../components/ui'

const RANGES: { id: '6' | '24' | '48'; label: string }[] = [
  { id: '6', label: '6 h' },
  { id: '24', label: '24 h' },
  { id: '48', label: '48 h' }
]

// The plot is 180px tall with a 22px x-axis row below it, and a 56px left gutter for the y tick labels. The top
// 14px stay free for the unit and the top tick's label.
const PLOT_H = 180
const GUTTER = 56
const PAD_TOP = 14

/** A number for an axis tick: as few digits as the step needs. */
const tick = (v: number): string => (v === 0 ? '0' : Number(v.toPrecision(3)).toLocaleString('en-US', { maximumFractionDigits: 3 }))

/** The crosshair time: 'Tue 14:32'. */
const clock = (t: number): string => new Date(t).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** The rendered width of an element, kept up to date by a ResizeObserver. */
function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.getBoundingClientRect().width))
    ro.observe(el)
    setWidth(el.getBoundingClientRect().width)
    return () => ro.disconnect()
  }, [ref])
  return width
}

/** GPU and CPU watts over the last 6, 24 or 48 hours: lines with working bands, a hover and keyboard crosshair, and gaps where Basalt did not run. */
export function PowerChart(): React.JSX.Element {
  const [range, setRange] = useState<RangeHours>(24)
  const [minutes, setMinutes] = useState<PowerMinute[] | null>(null)
  // The minute the crosshair sits on, by its t so a reload cannot shift it; null hides it.
  const [crossT, setCrossT] = useState<number | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const width = useWidth(wrapRef)

  // Load on mount, on range change and every 30 s; keep the previous data on screen while reloading.
  useEffect(() => {
    let live = true
    const load = (): void => {
      window.api.energyPower(Date.now() - range * 3600_000)
        .then((m) => { if (live) setMinutes(m) })
        .catch(() => {})
    }
    load()
    const id = setInterval(load, 30_000)
    return () => { live = false; clearInterval(id) }
  }, [range])

  const start = Date.now() - range * 3600_000
  const end = Date.now()
  const plotW = Math.max(0, width - GUTTER)
  const x = (t: number): number => GUTTER + ((t - start) / (end - start)) * plotW
  const scale = niceScale(powerTop(minutes ?? []))
  const y = (v: number): number => PLOT_H - (v / scale.top) * (PLOT_H - PAD_TOP)

  // The lines average a few minutes per point at the longer ranges; the crosshair and bands keep every minute.
  const per = minutesPerPoint(range)
  const segs = segments(downsample(minutes ?? [], per), per * 60_000 + 120_000)
  const bands = busyBands(minutes ?? [])
  const xTicks = timeTicks(start, end, range)
  const cpuMeasured = (minutes ?? []).some((m) => m.cpuW !== null)

  const cur = minutes === null || crossT === null ? null : minutes.find((m) => m.t === crossT) ?? null
  const tipLeft = cur === null ? 0 : x(cur.t + 30_000)
  const flip = tipLeft - GUTTER > plotW * 0.7

  const step = (d: number): void => {
    if (minutes === null || crossT === null) return
    const i = minutes.findIndex((m) => m.t === crossT)
    if (i < 0) return
    setCrossT(minutes[Math.min(minutes.length - 1, Math.max(0, i + d))]!.t)
  }

  return (
    <Section label="Power" aside={<Tabs value={String(range)} tabs={RANGES} onChange={(id) => setRange(Number(id) as RangeHours)} />}>
      <div ref={wrapRef}>
        {minutes === null ? null : minutes.length === 0 ? (
          <div className="empty">No power recorded in the last {range} hours: Basalt was not running.</div>
        ) : (
          <div className="pchart">
            <div className="pchart-legend">
              <span className="pchart-legend-item"><span className="pchart-key" style={{ background: 'var(--series-gpu)' }} />GPU</span>
              <span className="pchart-legend-item"><span className="pchart-key" style={{ background: 'var(--series-cpu)' }} />{cpuMeasured ? 'CPU' : 'CPU · not measured'}</span>
              <span className="pchart-legend-item"><span className="pchart-swatch" />Working</span>
            </div>
            <div className="pchart-plot">
              <svg
                width={Math.max(width, 1)}
                height={PLOT_H + 22}
                tabIndex={0}
                role="img"
                aria-label={`Power over the last ${range} hours`}
                onFocus={() => setCrossT(minutes !== null && minutes.length > 0 ? minutes[minutes.length - 1]!.t : null)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1) }
                  if (e.key === 'ArrowRight') { e.preventDefault(); step(1) }
                  if (e.key === 'Escape') setCrossT(null)
                }}
                onPointerMove={(e) => {
                  if (minutes === null) return
                  const rect = e.currentTarget.getBoundingClientRect()
                  const t = start + ((e.clientX - rect.left - GUTTER) / plotW) * (end - start)
                  const m = nearest(minutes, t)
                  if (m) setCrossT(m.t)
                }}
                onPointerLeave={() => setCrossT(null)}
              >
                {bands.map((b, i) => (
                  <rect key={i} className="pchart-band" x={x(b[0])} y={0} width={Math.max(0, x(b[1]) - x(b[0]))} height={PLOT_H} />
                ))}
                {scale.ticks.map((t) => (
                  <g key={t}>
                    <line className="pchart-grid" x1={GUTTER} x2={width} y1={y(t)} y2={y(t)} />
                    <text className="pchart-axis" x={GUTTER - 6} y={y(t) + 3} textAnchor="end">{tick(t)}</text>
                  </g>
                ))}
                <text className="pchart-axis" x={0} y={9}>W</text>
                {segs.map((run, i) => (
                  <g key={i}>
                    <path d={linePath(run, (m) => m.gpuW, x, y)} className="pchart-line" style={{ stroke: 'var(--series-gpu)' }} />
                    <path d={linePath(run, (m) => m.cpuW, x, y)} className="pchart-line" style={{ stroke: 'var(--series-cpu)' }} />
                  </g>
                ))}
                {xTicks.map((tk, i) => (
                  <text key={i} className="pchart-axis" x={x(tk.t)} y={PLOT_H + 15} textAnchor="middle">{tk.label}</text>
                ))}
                {cur ? (
                  <g>
                    <line className="pchart-cross" x1={x(cur.t + 30_000)} x2={x(cur.t + 30_000)} y1={0} y2={PLOT_H} />
                    <circle cx={x(cur.t + 30_000)} cy={y(cur.gpuW)} r={4} fill="var(--series-gpu)" stroke="var(--surface)" strokeWidth={2} />
                    {cur.cpuW !== null ? (
                      <circle cx={x(cur.t + 30_000)} cy={y(cur.cpuW)} r={4} fill="var(--series-cpu)" stroke="var(--surface)" strokeWidth={2} />
                    ) : null}
                  </g>
                ) : null}
              </svg>
              {cur ? (
                <div
                  className="pchart-tip"
                  style={{ left: `${flip ? tipLeft - 10 : tipLeft + 10}px`, top: '4px', transform: flip ? 'translateX(-100%)' : undefined }}
                >
                  <div className="pchart-tip-title">{clock(cur.t)}</div>
                  <div className="pchart-tip-row"><strong>{Math.round(cur.gpuW)} W</strong><span className="pchart-tip-label">GPU</span></div>
                  {cur.cpuW !== null ? (
                    <div className="pchart-tip-row"><strong>{Math.round(cur.cpuW)} W</strong><span className="pchart-tip-label">CPU</span></div>
                  ) : null}
                  <div className="pchart-tip-row"><strong>{Math.round(cur.gpuW + (cur.cpuW ?? 0))} W</strong><span className="pchart-tip-label">Total</span></div>
                  <div className="pchart-tip-label">{cur.busy >= 0.5 ? 'Working' : 'Loaded, idle'}</div>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </Section>
  )
}