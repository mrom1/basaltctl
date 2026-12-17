import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiCostLocal, formatMoney } from '@shared/apiPricing'
import {
  avgWatts, bucketMax, metricSegments, niceScale, xLabels, METRIC_LAYOUT, SERIES,
  type Bucket, type Metric, type MetricCtx, type SeriesKey, type View
} from '@shared/energyView'
import { Button, formatNumber, formatTokens } from './ui'

/** A number for an axis tick: as few digits as the step needs. */
const tick = (v: number): string => (v === 0 ? '0' : Number(v.toPrecision(3)).toLocaleString('en-US', { maximumFractionDigits: 3 }))

/** The colour a series is drawn in; the PC bar shares the GPU colour. */
const seriesColor = (key: SeriesKey): string => (key === 'pc' ? 'var(--series-gpu)' : `var(--series-${key})`)

/** The name a series is shown under; the API series shows the chosen model's name. */
const seriesLabel = (ctx: MetricCtx, key: SeriesKey): string => (key === 'api' ? ctx.api?.name ?? SERIES.api : SERIES[key])

/** A value in the metric's units, for tooltips and legend totals. */
const fmtValue = (v: number, metric: Metric, currency: string): string => {
  if (metric === 'energy') return `${formatNumber(v, v < 10 ? 2 : 1)} kWh`
  if (metric === 'cost') return formatMoney(v, currency)
  if (metric === 'tokens') return formatTokens(v)
  return `${formatNumber(v, 1)} h`
}

const UNIT: Record<Metric, (currency: string) => string> = {
  energy: () => 'kWh',
  cost: (c) => c,
  tokens: () => 'tokens',
  time: () => 'hours'
}

/** The rendered width of an element, kept up to date by a ResizeObserver. */
function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0))
    ro.observe(el)
    setWidth(el.getBoundingClientRect().width)
    return () => ro.disconnect()
  }, [ref])
  return width
}

interface Props {
  buckets: Bucket[]
  view: View
  metric: Metric
  ctx: MetricCtx
  /** ISO currency code for money (formatMoney). */
  currency: string
  /** The bucket that is now (today, this month, this hour). */
  currentKey: string | null
  onDrill(view: View): void
}

/** Stacked or grouped bars with a y-axis and labels; hover or focus shows a tooltip, click selects a bucket for the detail panel. */
export function EnergyChart({ buckets, view, metric, ctx, currency, currentKey, onDrill }: Props): React.JSX.Element {
  const [hover, setHover] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const areaRef = useRef<HTMLDivElement | null>(null)
  const width = useWidth(areaRef)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const [tipWidth, setTipWidth] = useState(0)
  // The tip only renders while hovering, so measure it after it mounts.
  useLayoutEffect(() => { setTipWidth(tipRef.current?.offsetWidth ?? 0) }, [hover, metric, ctx.api])

  // A new view means the old selection is no longer on screen.
  useEffect(() => { setSelected(null) }, [view])

  const layout = METRIC_LAYOUT[metric]
  const segs = buckets.map((b) => metricSegments(b, metric, ctx))
  const scale = niceScale(Math.max(0, ...segs.map((s) => bucketMax(s, layout))))
  const labels = xLabels(buckets, view, width, currentKey)

  // Legend series in first-appearance order, with the view's total for each.
  const seriesKeys: SeriesKey[] = []
  const totals = new Map<SeriesKey, number>()
  for (const s of segs) {
    for (const seg of s) {
      if (!seriesKeys.includes(seg.key)) seriesKeys.push(seg.key)
      totals.set(seg.key, (totals.get(seg.key) ?? 0) + seg.value)
    }
  }

  const hoverIndex = hover === null ? -1 : buckets.findIndex((b) => b.key === hover)
  const sel = selected === null ? null : buckets.find((b) => b.key === selected) ?? null

  return (
    <div className="echart">
      {seriesKeys.length > 1 ? (
        <div className="echart-legend">
          {seriesKeys.map((key) => (
            <span key={key} className="echart-legend-item">
              <span className="echart-swatch" style={{ background: seriesColor(key) }} />
              <span className="echart-legend-label">{seriesLabel(ctx, key)}</span>
              <span className="echart-legend-total mono">{fmtValue(totals.get(key) ?? 0, metric, currency)}</span>
              {key === 'api' && seriesKeys.includes('pc') ? (
                <span className="echart-legend-label"> · saved {formatMoney((totals.get('api') ?? 0) - (totals.get('pc') ?? 0), currency)}</span>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
      <div className="echart-plot">
        <div className="echart-y mono">
          {scale.ticks.map((t) => (
            <span key={t} style={{ bottom: `${(t / scale.top) * 100}%` }}>{tick(t)}</span>
          ))}
          <span className="echart-unit">{UNIT[metric](currency)}</span>
        </div>
        <div className="echart-area" ref={areaRef} onMouseLeave={() => setHover(null)}>
          {scale.ticks.map((t) => (
            <div key={t} className={`echart-grid${t === 0 ? ' base' : ''}`} style={{ bottom: `${(t / scale.top) * 100}%` }} />
          ))}
          <div className="echart-bars">
            {buckets.map((b, i) => {
              const col = segs[i] ?? []
              return (
                <button
                  key={b.key}
                  className={`echart-col${hover === b.key ? ' on' : ''}${selected === b.key ? ' sel' : ''}`}
                  onMouseEnter={() => setHover(b.key)}
                  onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setHover(b.key) }}
                  onBlur={() => setHover((h) => (h === b.key ? null : h))}
                  onClick={() => setSelected((s) => (s === b.key ? null : b.key))}
                  onKeyDown={(e) => { if (e.key === 'Escape') setSelected(null) }}
                  aria-pressed={selected === b.key}
                  aria-label={b.title}
                >
                  {col.some((s) => s.value > 0) ? (
                    <span className={`echart-group ${layout}`}>
                      {layout === 'stack'
                        ? col.filter((s) => s.value > 0).map((seg, i, rendered) => (
                            <span key={seg.key} className={`echart-seg${i === rendered.length - 1 ? ' top' : ''}`} style={{ height: `${(seg.value / scale.top) * 100}%`, background: seriesColor(seg.key) }} />
                          ))
                        : col.map((seg) => (
                            <span key={seg.key} className="echart-seg" style={{ height: `${(seg.value / scale.top) * 100}%`, background: seriesColor(seg.key) }} />
                          ))}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
          {hoverIndex >= 0 && buckets[hoverIndex] ? (() => {
            const b = buckets[hoverIndex] as Bucket
            const col = segs[hoverIndex] ?? []
            const w = avgWatts(b)
            const total = col.reduce((s, seg) => s + seg.value, 0)
            const centre = ((hoverIndex + 0.5) / buckets.length) * width
            return (
              <div
                ref={tipRef}
                className="echart-tip"
                style={{ left: `${Math.min(Math.max(centre - tipWidth / 2, 0), width - tipWidth)}px` }}
              >
                <div className="echart-tip-title">{b.title}</div>
                {col.some((s) => s.value > 0) ? (
                  <>
                    {col.map((seg) => (
                      <div key={seg.key} className="echart-tip-row">
                        <span className="echart-tip-key" style={{ background: seriesColor(seg.key) }} />
                        <strong>{fmtValue(seg.value, metric, currency)}</strong>
                        <span className="echart-tip-label">{seriesLabel(ctx, seg.key)}</span>
                      </div>
                    ))}
                    {layout === 'stack' && col.length > 1 ? (
                      <div className="echart-tip-row">
                        <span className="echart-tip-key" />
                        <strong>{fmtValue(total, metric, currency)}</strong>
                        <span className="echart-tip-label">Total</span>
                      </div>
                    ) : null}
                    {b.seconds > 0 ? (
                      <div className="echart-tip-muted">
                        {formatNumber(b.seconds / 3600, 1)} h running · {formatNumber(b.busySeconds / 3600, 1)} h working{w === null ? '' : ` · avg ${Math.round(w)} W`}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="echart-tip-muted">Basalt did not run</div>
                )}
              </div>
            )
          })() : null}
        </div>
      </div>
      <div className="echart-x mono">
        {buckets.map((b, i) => (
          <span key={b.key} className={b.key === currentKey ? 'now' : undefined}>{labels[i] ?? ''}</span>
        ))}
      </div>
      {sel ? (
        <div className="echart-detail">
          <h3>{sel.title}</h3>
          <dl>
            <dt>GPU energy</dt><dd className="mono">{formatNumber(sel.gpuWh / 1000, 2)} kWh</dd>
            <dt>CPU energy</dt><dd className="mono">{sel.cpuSeconds === 0 ? 'not measured' : `${formatNumber(sel.cpuWh / 1000, 2)} kWh`}</dd>
            <dt>Electricity</dt><dd className="mono">{formatMoney((sel.wh / 1000) * ctx.pricePerKwh, currency)}</dd>
            {ctx.api ? (
              <dt>API cost</dt>
            ) : null}
            {ctx.api ? (
              <dd className="mono">{formatMoney(apiCostLocal({ promptTokens: sel.promptTokens, cachedTokens: sel.cachedTokens, outputTokens: sel.outputTokens }, ctx.api, ctx.usdRate), currency)}</dd>
            ) : null}
            <dt>Running</dt><dd className="mono">{formatNumber(sel.seconds / 3600, 1)} h</dd>
            <dt>Working</dt><dd className="mono">{formatNumber(sel.busySeconds / 3600, 1)} h</dd>
            <dt>Average power</dt><dd className="mono">{avgWatts(sel) === null ? '–' : `${Math.round(avgWatts(sel) as number)} W`}</dd>
            <dt>Prompt tokens</dt><dd className="mono">{formatTokens(sel.promptTokens)}</dd>
            <dt>Cached tokens</dt><dd className="mono">{formatTokens(sel.cachedTokens)}</dd>
            <dt>Written tokens</dt><dd className="mono">{formatTokens(sel.outputTokens)}</dd>
            <dt>Requests</dt><dd className="mono">{formatNumber(sel.requests)}</dd>
          </dl>
          {sel.drill ? (
            <Button onClick={() => { if (sel.drill) onDrill(sel.drill) }}>Show its {sel.drill.kind === 'day' ? 'hours' : 'days'}</Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
