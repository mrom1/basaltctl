import { useEffect, useState } from 'react'
import { avgWatts, buckets as toBuckets, dayKey, monthKey, parents, sinceKey, step, viewTitle, type Metric, type View } from '@shared/energyView'
import type { EnergySummary } from '@shared/ipc'
import type { EnergyHour } from '@shared/settings'
import { formatMoney, type ApiModel, type PriceCatalog } from '@shared/apiPricing'
import type { MetricCtx } from '@shared/energyView'
import { EnergyChart } from '../components/EnergyChart'
import { formatNumber, formatTokens, Section, Select, Tabs } from '../components/ui'
import { useApp } from '../store'
import { ApiComparison } from './energy/ApiComparison'
import { CpuSensorCard } from './energy/CpuSensorCard'
import { EnergySetup } from './energy/EnergySetup'
import { PowerChart } from './energy/PowerChart'
import { PowerLimitCard } from './energy/PowerLimitCard'

const METRICS: { id: Metric; label: string }[] = [
  { id: 'energy', label: 'Energy' },
  { id: 'cost', label: 'Cost' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'time', label: 'Time' }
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
  const settings = useApp((s) => s.settings)
  const usdRate = settings?.energy?.usdRate ?? 0
  const [catalog, setCatalog] = useState<PriceCatalog | null>(null)
  const [modelId, setModelId] = useState<string | null>(null)
  const now = new Date()
  const since = sinceKey(view, now)

  useEffect(() => {
    let live = true
    window.api.energyPrices(false).then((c) => { if (live) setCatalog(c) })
    return () => { live = false }
  }, [])

  // The compare models that exist in the catalog, in settings' order.
  const models: ApiModel[] = (settings?.energy?.compareModels ?? [])
    .map((id) => (catalog?.models ?? []).find((m) => m.id === id))
    .filter((m): m is ApiModel => m !== undefined)
  const chosen = models.find((m) => m.id === modelId) ?? models[0] ?? null
  const ctx: MetricCtx = { pricePerKwh, usdRate, api: metric === 'cost' ? chosen : null }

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
  const money = (v: number): string => formatMoney(v, currency)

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
        {metric === 'cost' && models.length ? (
          <div className="echart-compare">
            <span className="muted small">Compare with</span>
            <Select value={chosen?.id ?? ''} options={models.map((m) => ({ value: m.id, label: m.name }))} onChange={setModelId} />
          </div>
        ) : null}
      </div>
      {hours === null ? <div className="muted">Loading…</div> : (
        <EnergyChart buckets={list} view={view} metric={metric} ctx={ctx} currency={currency} currentKey={currentKey} onDrill={show} />
      )}
      {hours !== null && used.length ? (
        <table className="table echart-table">
          <thead>
            <tr>
              <th>{view.kind === 'year' ? 'Month' : view.kind === 'day' ? 'Hour' : 'Day'}</th>
              <th className="num">Running</th><th className="num">Working</th><th className="num">GPU energy</th><th className="num">CPU energy</th><th className="num">Electricity</th><th className="num">Avg power</th>
              <th className="num">Prompt</th><th className="num">Written</th><th className="num">Requests</th><th className="num" title="Energy (GPU and CPU) per 1,000 written tokens">Wh / 1k tokens</th>
            </tr>
          </thead>
          <tbody>
            {[...used].reverse().map((b) => {
              const w = avgWatts(b)
              return (
                <tr key={b.key} className={b.drill ? 'clickable' : undefined} onClick={() => b.drill && show(b.drill)} title={b.drill ? 'Show in detail' : undefined}>
                  <td>{b.title}</td>
                  <td className="num mono">{formatNumber(b.seconds / 3600, 1)} h</td>
                  <td className="num mono">{formatNumber(b.busySeconds / 3600, 1)} h</td>
                  <td className="num mono">{formatNumber(b.gpuWh / 1000, 2)} kWh</td>
                  <td className="num mono">{b.cpuSeconds === 0 ? '–' : `${formatNumber(b.cpuWh / 1000, 2)} kWh`}</td>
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

/** The Energy page: setup, CPU sensor offer, live hero, power chart and limit, usage table, API comparison and the history chart. */
export function EnergyPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [summary, setSummary] = useState<EnergySummary | null>(null)

  useEffect(() => {
    const load = (): void => void window.api.energySummary().then(setSummary)
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [settings?.energy])

  if (!settings || !summary) return <div />
  const e = settings.energy
  const c = summary.currency
  const money = (v: number): string => formatMoney(v, c)
  const today = summary.periods[0]
  const live = summary.liveWatts
  const cpu = summary.liveCpuWatts
  if (!today) return <div />

  return (
    <>
      <EnergySetup />
      <CpuSensorCard />

      <div className="hero">
        <div className="hero-cell">
          <span className="label">Drawing now</span>
          <span className={`hero-num${live !== null ? ' live' : ''}`}>{live === null ? '–' : Math.round(cpu !== null ? live + cpu : live)}<span className="unit">W</span></span>
          <span className="muted small mono">{live === null ? 'Basalt is not running' : cpu !== null ? `GPU ${Math.round(live)} W · CPU ${Math.round(cpu)} W` : 'GPU only · CPU not measured'}</span>
        </div>
        <div className="hero-cell">
          <span className="label">Energy today</span>
          <span className="hero-num">{formatNumber(today.kwh, 2)}<span className="unit">kWh</span></span>
          <span className="muted small mono">{money(today.cost)} · {formatTokens(today.outputTokens)} tokens written</span>
        </div>
        <div className="hero-cell">
          <span className="label">Energy per million tokens</span>
          <span className="hero-num">{summary.whPerMillion === null ? '–' : formatNumber(summary.whPerMillion / 1000, 2)}<span className="unit">kWh</span></span>
          <span className="muted small mono">{summary.whPerMillion === null ? 'shown after 10,000 written tokens' : `${money((summary.whPerMillion / 1000) * e.pricePerKwh)} per million output tokens`}</span>
        </div>
      </div>

      <PowerChart />

      <PowerLimitCard />

      <Section label="Usage and cost">
        <table className="table">
          <thead>
            <tr><th /><th className="num">Running</th><th className="num">Working</th><th className="num">GPU</th><th className="num">CPU</th><th className="num">Electricity</th><th className="num">Prompt</th><th className="num">Cached</th><th className="num">Written</th></tr>
          </thead>
          <tbody>
            {summary.periods.map((p) => (
              <tr key={p.label}>
                <td>{p.label}</td>
                <td className="num mono">{formatNumber(p.hours, 1)} h</td>
                <td className="num mono">{formatNumber(p.busyHours, 1)} h</td>
                <td className="num mono">{formatNumber(p.gpuKwh, 2)} kWh</td>
                <td className="num mono">{p.cpuHours === 0 ? '–' : `${formatNumber(p.cpuKwh, 2)} kWh`}</td>
                <td className="num mono accent">{money(p.cost)}</td>
                <td className="num mono">{formatTokens(p.promptTokens)}</td>
                <td className="num mono">{formatTokens(p.cachedTokens)}</td>
                <td className="num mono">{formatTokens(p.outputTokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          Energy is the measured power of the GPU and, with the CPU sensor, of the CPU package (and memory, where the CPU reports it) while Basalt runs. The
          mainboard, drives and fans have no power sensors and are not counted. Other programs using the GPU or CPU at the same time are counted too. Working
          is the time a request was running.
        </p>
      </Section>

      <ApiComparison summary={summary} />

      <History pricePerKwh={e.pricePerKwh} currency={c} />
    </>
  )
}
