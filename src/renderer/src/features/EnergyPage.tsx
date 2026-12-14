import { useEffect, useState } from 'react'
import type { EnergySummary } from '@shared/ipc'
import { Bars } from '../components/Sparkline'
import { Button, Field, formatNumber, formatTokens, NumberInput, Section, TextInput } from '../components/ui'
import { useApp } from '../store'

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

      <Section label="Last 30 days">
        <Bars values={summary.days.map((d) => d.kwh)} labels={summary.days.map((d) => `${d.day}: ${d.kwh.toFixed(2)} kWh, ${formatTokens(d.outputTokens)} tokens`)} />
        <div className="bars-axis mono small muted"><span>{summary.days[0]?.day}</span><span>{summary.days.at(-1)?.day}</span></div>
      </Section>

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
