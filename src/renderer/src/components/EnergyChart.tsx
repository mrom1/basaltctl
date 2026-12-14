import { useState } from 'react'
import { avgWatts, metricValue, niceScale, type Bucket, type Metric, type View } from '@shared/energyView'
import { formatNumber, formatTokens } from './ui'

/** A number for an axis tick: as few digits as the step needs. */
const tick = (v: number): string => (v === 0 ? '0' : Number(v.toPrecision(3)).toLocaleString('en-US', { maximumFractionDigits: 3 }))

export function formatMetric(v: number, metric: Metric, currency: string): string {
  if (metric === 'energy') return `${formatNumber(v, v < 10 ? 2 : 1)} kWh`
  if (metric === 'cost') return `${formatNumber(v, v < 10 ? 2 : 0)} ${currency}`
  if (metric === 'tokens') return `${formatTokens(v)} tokens`
  return `${formatNumber(v, 1)} h`
}

export const METRIC_UNIT: Record<Metric, (currency: string) => string> = {
  energy: () => 'kWh',
  cost: (c) => c,
  tokens: () => 'tokens written',
  time: () => 'hours running'
}

/** One line about a bar: what it holds, for the readout above the chart. */
export function describe(b: Bucket, pricePerKwh: number, currency: string): string {
  if (!b.seconds && !b.outputTokens) return `${b.title} · Basalt did not run`
  const w = avgWatts(b)
  return [
    b.title,
    `${formatNumber(b.wh / 1000, 2)} kWh`,
    `${formatNumber((b.wh / 1000) * pricePerKwh, 2)} ${currency}`,
    `${formatNumber(b.seconds / 3600, 1)} h running`,
    w === null ? null : `avg ${Math.round(w)} W`,
    `${formatTokens(b.outputTokens)} tokens written`
  ].filter(Boolean).join(' · ')
}

interface Props {
  buckets: Bucket[]
  metric: Metric
  pricePerKwh: number
  currency: string
  /** The bar that is now (today, this month, this hour), marked. */
  currentKey: string | null
  onDrill(view: View): void
}

/** Bars with a y-axis and labels; a bar shows its details on hover and opens the next level on click. */
export function EnergyChart({ buckets, metric, pricePerKwh, currency, currentKey, onDrill }: Props): React.JSX.Element {
  const [hover, setHover] = useState<Bucket | null>(null)
  const values = buckets.map((b) => metricValue(b, metric, pricePerKwh))
  const scale = niceScale(Math.max(0, ...values))
  const every = Math.max(1, Math.ceil(buckets.length / 12))
  const total = values.reduce((s, v) => s + v, 0)

  return (
    <div className="echart">
      <div className="echart-readout mono small">
        {hover
          ? <>{describe(hover, pricePerKwh, currency)}{hover.drill ? <span className="muted"> · click for {hover.drill.kind === 'day' ? 'its hours' : 'its days'}</span> : null}</>
          : <span className="muted">Total {formatMetric(total, metric, currency)} · point at a bar for details{buckets[0]?.drill ? ', click it to zoom in' : ''}</span>}
      </div>
      <div className="echart-plot">
        <div className="echart-y mono">
          {scale.ticks.map((t) => (
            <span key={t} style={{ bottom: `${(t / scale.top) * 100}%` }}>{tick(t)}</span>
          ))}
          <span className="echart-unit">{METRIC_UNIT[metric](currency)}</span>
        </div>
        <div className="echart-area" onMouseLeave={() => setHover(null)}>
          {scale.ticks.map((t) => (
            <div key={t} className={`echart-grid${t === 0 ? ' base' : ''}`} style={{ bottom: `${(t / scale.top) * 100}%` }} />
          ))}
          <div className="echart-bars">
            {buckets.map((b, i) => {
              const v = values[i] ?? 0
              return (
                <button
                  key={b.key}
                  className={`echart-col${b.drill ? ' drill' : ''}${hover?.key === b.key ? ' on' : ''}${b.key === currentKey ? ' now' : ''}`}
                  onMouseEnter={() => setHover(b)}
                  onFocus={() => setHover(b)}
                  onClick={() => b.drill && onDrill(b.drill)}
                  aria-label={describe(b, pricePerKwh, currency)}
                >
                  <span className="echart-bar" style={{ height: `${(v / scale.top) * 100}%` }} />
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <div className="echart-x mono">
        {buckets.map((b, i) => (
          // Every few bars, and the current one when it does not crowd a neighbour's label.
          <span key={b.key} className={b.key === currentKey ? 'now' : undefined}>
            {i % every === 0 || (b.key === currentKey && i % every !== 1 && i % every !== every - 1) ? b.label : ''}
          </span>
        ))}
      </div>
    </div>
  )
}
