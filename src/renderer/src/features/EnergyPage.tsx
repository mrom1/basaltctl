import { useEffect, useState } from 'react'
import { avgWatts, buckets as toBuckets, dayKey, monthKey, parents, sinceKey, step, viewTitle, type Metric, type View } from '@shared/energyView'
import type { EnergySummary } from '@shared/ipc'
import type { EnergyHour } from '@shared/settings'
import { EnergyChart } from '../components/EnergyChart'
import { Button, Field, formatNumber, formatTokens, NumberInput, Section, Tabs, TextInput } from '../components/ui'
import { useApp } from '../store'

const METRICS: { id: Metric; label: string }[] = [
  { id: 'energy', label: 'Energy' },
  { id: 'cost', label: 'Cost' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'time', label: 'Running time' }
]

const sameView = (a: View, b: View): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The chart over time: 30 days or 12 months, a month's days, a day's hours; with a table of the same. */
function History({ pricePerKwh, currency }: { pricePerKwh: number; currency: string }): React.JSX.Element {
  const [view, setView] = useState<View>({ kind: 'recent' })
  // Which of the two overviews the user came from, for the way back.
  const [origin, setOrigin] = useState<'recent' | 'year'>('recent')
  const show = (v: View): void => {
    if (v.kind === 'recent' || v.kind === 'year') setOrigin(v.kind)
    else if (v.kind === 'month') setOrigin('year')
    setView(v)
  }
  const [metric, setMetric] = useState<Metric>('energy')
  const [hours, setHours] = useState<EnergyHour[] | null>(null)
  const now = new Date()
  const since = sinceKey(view, now)

  useEffect(() => {
    let live = true
    const load = (): void => void window.api.energyHours(since).then((h) => live && setHours(h))
    load()
    const t = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [since])

  const list = hours ? toBuckets(hours, view, now) : []
  const currentKey = view.kind === 'year' ? monthKey(now) : view.kind === 'day' ? `${dayKey(now)}T${String(now.getHours()).padStart(2, '0')}` : dayKey(now)
  const used = list.filter((b) => b.seconds > 0 || b.outputTokens > 0)
  const prev = step(view, -1, now)
  const next = step(view, 1, now)
  const money = (v: number): string => `${formatNumber(v, 2)} ${currency}`

  return (
    <Section label="History" aside={<Tabs value={metric} tabs={METRICS} onChange={setMetric} />}>
      <div className="echart-nav">
        <Tabs value={origin} tabs={[{ id: 'recent', label: 'Last 30 days' }, { id: 'year', label: '12 months' }]} onChange={(id) => show({ kind: id })} />
        {view.kind === 'month' || view.kind === 'day' ? (
          <div className="echart-path">
            {parents(view, origin).map((p) => (
              <span key={JSON.stringify(p)}><button className="link" onClick={() => show(p)}>{viewTitle(p)}</button> › </span>
            ))}
            <b>{viewTitle(view)}</b>
            <span className="echart-step">
              <button className="link" disabled={!prev} onClick={() => prev && setView(prev)} aria-label="Previous">‹</button>
              <button className="link" disabled={!next} onClick={() => next && setView(next)} aria-label="Next">›</button>
            </span>
          </div>
        ) : null}
      </div>
      {hours === null ? <div className="muted">Loading…</div> : (
        <EnergyChart buckets={list} metric={metric} pricePerKwh={pricePerKwh} currency={currency} currentKey={currentKey} onDrill={show} />
      )}
      {hours !== null && used.length ? (
        <table className="table echart-table">
          <thead>
            <tr>
              <th>{view.kind === 'year' ? 'Month' : view.kind === 'day' ? 'Hour' : 'Day'}</th>
              <th className="num">Running</th><th className="num">Energy</th><th className="num">Electricity</th><th className="num">Avg power</th>
              <th className="num">Prompt</th><th className="num">Written</th><th className="num">Requests</th><th className="num" title="Energy per 1,000 written tokens">Wh / 1k tokens</th>
            </tr>
          </thead>
          <tbody>
            {[...used].reverse().map((b) => {
              const w = avgWatts(b)
              return (
                <tr key={b.key} className={b.drill ? 'clickable' : undefined} onClick={() => b.drill && show(b.drill)} title={b.drill ? 'Show in detail' : undefined}>
                  <td>{b.title}</td>
                  <td className="num mono">{formatNumber(b.seconds / 3600, 1)} h</td>
                  <td className="num mono">{formatNumber(b.wh / 1000, 2)} kWh</td>
                  <td className="num mono accent">{money((b.wh / 1000) * pricePerKwh)}</td>
                  <td className="num mono">{w === null ? '–' : `${Math.round(w)} W`}</td>
                  <td className="num mono">{formatTokens(b.promptTokens)}</td>
                  <td className="num mono">{formatTokens(b.outputTokens)}</td>
                  <td className="num mono">{formatNumber(b.requests)}</td>
                  <td className="num mono">{b.outputTokens ? formatNumber(b.wh / (b.outputTokens / 1000), 1) : '–'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : hours !== null ? (
        <div className="empty" style={{ marginTop: 14 }}>Basalt did not run {sameView(view, { kind: 'recent' }) ? 'in the last 30 days' : view.kind === 'year' ? 'in the last 12 months' : `in ${viewTitle(view)}`}.</div>
      ) : null}
    </Section>
  )
}

export function EnergyPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [summary, setSummary] = useState<EnergySummary | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)

  useEffect(() => {
    const load = (): void => void window.api.energySummary().then(setSummary)
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [settings?.energy])

  if (!settings || !summary) return <div />
  const e = settings.energy
  const c = summary.currency
  const money = (v: number): string => `${formatNumber(v, v < 10 ? 2 : 0)} ${c}`
  const setEnergy = (patch: Partial<typeof e>): Promise<unknown> => window.api.updateSettings({ energy: { ...e, ...patch } })
  const today = summary.periods[0]

  return (
    <>
      <div className="hero">
        <div className="hero-cell">
          <span className="label">Drawing now</span>
          <span className={`hero-num${summary.liveWatts !== null ? ' live' : ''}`}>{summary.liveWatts === null ? '–' : Math.round(summary.liveWatts)}<span className="unit">W</span></span>
          <span className="muted small mono">{summary.liveWatts === null ? 'Basalt is not running' : `GPU + ${e.restWatts} W for the rest of the PC`}</span>
        </div>
        <div className="hero-cell">
          <span className="label">Today</span>
          <span className="hero-num">{formatNumber(today?.kwh ?? 0, 2)}<span className="unit">kWh</span></span>
          <span className="muted small mono">{money(today?.cost ?? 0)} · {formatTokens(today?.outputTokens ?? 0)} tokens written</span>
        </div>
        <div className="hero-cell">
          <span className="label">Energy per million tokens</span>
          <span className="hero-num">{summary.whPerMillion === null ? '–' : formatNumber(summary.whPerMillion / 1000, 2)}<span className="unit">kWh</span></span>
          <span className="muted small mono">{summary.whPerMillion === null ? 'shown after 10,000 written tokens' : `${money((summary.whPerMillion / 1000) * e.pricePerKwh)} per million output tokens`}</span>
        </div>
      </div>

      <Section label="Usage and cost">
        <table className="table">
          <thead>
            <tr><th /><th className="num">Running</th><th className="num">Energy</th><th className="num">Electricity</th><th className="num">Prompt</th><th className="num">Written</th><th className="num">Same tokens at API prices</th></tr>
          </thead>
          <tbody>
            {summary.periods.map((p) => (
              <tr key={p.label}>
                <td>{p.label}</td>
                <td className="num mono">{formatNumber(p.hours, 1)} h</td>
                <td className="num mono">{formatNumber(p.kwh, 2)} kWh</td>
                <td className="num mono accent">{money(p.cost)}</td>
                <td className="num mono">{formatTokens(p.promptTokens)}</td>
                <td className="num mono">{formatTokens(p.outputTokens)}</td>
                <td className="num mono">{money(p.apiCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          Energy counts while Basalt runs: the GPU's measured power plus the fixed rest-of-PC watts below. A game or other program on the same GPU at the same time is counted too.
          Tokens come from Basalt's own counters. API prices: {money(e.apiInputPerM)} per million prompt tokens, {money(e.apiOutputPerM)} per million written.
        </p>
      </Section>

      <History pricePerKwh={e.pricePerKwh} currency={c} />


      <Section label="Prices">
        <div className="form">
          <Field label="Electricity price" hint="Per kWh."><NumberInput value={e.pricePerKwh} min={0} step={0.01} onChange={(v) => setEnergy({ pricePerKwh: v ?? 0 })} /></Field>
          <Field label="Currency"><TextInput value={e.currency} onChange={(v) => setEnergy({ currency: v })} /></Field>
          <Field label="Rest of the PC (W)" hint="The GPU reports only its own power. Add CPU, RAM, board and power-supply losses while Basalt runs; 60-120 W is typical."><NumberInput value={e.restWatts} min={0} step={10} onChange={(v) => setEnergy({ restWatts: v ?? 0 })} /></Field>
          <Field label="API price, prompt" hint="Per million tokens, to compare with a paid API."><NumberInput value={e.apiInputPerM} min={0} step={0.1} onChange={(v) => setEnergy({ apiInputPerM: v ?? 0 })} /></Field>
          <Field label="API price, output" hint="Per million tokens."><NumberInput value={e.apiOutputPerM} min={0} step={0.1} onChange={(v) => setEnergy({ apiOutputPerM: v ?? 0 })} /></Field>
        </div>
        <div className="row">
          {confirmReset ? (
            <>
              <span className="note warn">Delete all recorded energy and token history?</span>
              <Button kind="danger" onClick={async () => {
                await window.api.resetEnergy()
                setConfirmReset(false)
                setSummary(await window.api.energySummary())
              }}>Delete history</Button>
              <Button kind="ghost" onClick={() => setConfirmReset(false)}>Keep it</Button>
            </>
          ) : (
            <Button kind="ghost" onClick={() => setConfirmReset(true)}>Reset history</Button>
          )}
        </div>
      </Section>
    </>
  )
}
