/** A filled line chart in Basalt's style: an ember line over a dark fill, no axes. */
export function Sparkline({ values, height = 36, width = 160 }: { values: number[]; height?: number; width?: number }): React.JSX.Element {
  if (values.length < 2) return <svg width={width} height={height} />
  const max = Math.max(...values, 1)
  const step = width / (values.length - 1)
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(height - (v / max) * (height - 2) - 1).toFixed(1)}`)
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="sparkline">
      <polygon points={`0,${height} ${pts.join(' ')} ${width},${height}`} className="spark-fill" />
      <polyline points={pts.join(' ')} className="spark-line" />
    </svg>
  )
}

/** Vertical bars, oldest left, as Basalt's "tokens per request" chart. */
export function Bars({ values, labels, height = 140 }: { values: number[]; labels?: string[]; height?: number }): React.JSX.Element {
  const max = Math.max(...values, 1e-9)
  const w = 100 / Math.max(values.length, 1)
  return (
    <div className="bars" style={{ height }}>
      {values.map((v, i) => (
        <div key={i} className="bar-col" style={{ width: `${w}%` }} title={labels?.[i]}>
          <div className="bar-v" style={{ height: `${(v / max) * 100}%` }} />
        </div>
      ))}
    </div>
  )
}
