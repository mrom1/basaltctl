import { useCallback, useEffect, useState } from 'react'
import type { GpuPowerInfo, PowerAlert } from '@shared/ipc'
import { Button, NumberInput, Section, Toggle } from '../../components/ui'
import { useApp } from '../../store'

const watts = (w: number | null): string => (w === null ? '?' : `${Math.round(w * 10) / 10} W`)

/**
 * The GPU power limit, per card, in the range the driver allows. Setting it asks Windows for administrator rights;
 * a startup task keeps it after a restart. The watchdog's warnings for the card show here too.
 */
export function PowerLimitCard(): React.JSX.Element | null {
  const settings = useApp((s) => s.settings)
  const alerts = useApp((s) => s.powerAlerts)
  const gpu = useApp((s) => s.gpu)
  const [cards, setCards] = useState<GpuPowerInfo[] | null>(null)
  const load = useCallback(() => void window.api.gpuPower().then(setCards), [])

  useEffect(() => {
    load()
    const t = setInterval(load, 15_000)
    return () => clearInterval(t)
  }, [load])

  if (!settings || !cards || cards.length === 0) return null
  const targets = settings.gpuPower.limits

  return (
    <Section label="GPU power limit">
      <p className="muted small power-intro">
        A lower limit keeps the card cooler and quieter and often costs little speed. The range comes from the NVIDIA driver. Windows asks for
        administrator rights each time you change it, and drops the limit at a restart, so basaltctl adds a startup task that sets it again.
      </p>
      {cards.map((c) => (
        <CardLimit key={c.uuid} card={c} target={targets[c.uuid] ?? null} drawW={gpu.find((g) => g.uuid === c.uuid)?.powerW ?? null} alert={alerts.find((a) => a.uuid === c.uuid) ?? null} onDone={load} />
      ))}
      <Toggle
        checked={settings.gpuPower.watch}
        onChange={(watch) => void window.api.updateSettings({ gpuPower: { ...settings.gpuPower, watch } })}
        label="Warn when a card draws clearly more than its limit for a while, or its limit was reset"
      />
    </Section>
  )
}

function CardLimit({ card, target, drawW, alert, onDone }: { card: GpuPowerInfo; target: number | null; drawW: number | null; alert: PowerAlert | null; onDone: () => void }): React.JSX.Element {
  const [draft, setDraft] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ kind: 'ok' | 'err' | 'cancelled'; text: string } | null>(null)
  const shown = draft ?? target ?? card.limitW

  const apply = async (w: number | null): Promise<void> => {
    setBusy(true)
    setResult(null)
    const r = await window.api.setPowerLimits({ [card.uuid]: w })
    setBusy(false)
    if (r.cancelled) setResult({ kind: 'cancelled', text: 'Nothing was changed.' })
    else if (r.error) setResult({ kind: 'err', text: r.error })
    else {
      setDraft(null)
      setResult({ kind: 'ok', text: w === null ? `Back to the card's own ${watts(card.defaultW)}; the startup task no longer sets it.` : `Limited to ${watts(w)}, also after a restart.` })
    }
    onDone()
  }

  const inRange = shown !== null && card.minW !== null && card.maxW !== null && shown >= card.minW && shown <= card.maxW
  const atDefault = card.limitW !== null && card.defaultW !== null && Math.abs(card.limitW - card.defaultW) < 0.5
  // Without a limit of basaltctl's, one set elsewhere can be taken over as it is, to keep it after restarts.
  const changed = shown !== null && (target === null ? !atDefault || card.defaultW === null || Math.abs(shown - card.defaultW) > 0.5 : Math.abs(shown - target) > 0.5)

  return (
    <div className="power-card">
      <div className="power-head">
        <b>{card.name}</b>
        <span className="muted small mono">
          now {watts(card.limitW)} · default {watts(card.defaultW)} · range {watts(card.minW)} to {watts(card.maxW)}{drawW !== null ? ` · drawing ${watts(drawW)}` : ''}
        </span>
      </div>
      {!card.adjustable ? (
        <div className="muted small">The driver does not let this card's power limit be changed.</div>
      ) : (
        <>
          <div className="row">
            <NumberInput value={shown} min={card.minW ?? undefined} max={card.maxW ?? undefined} step={5} onChange={setDraft} />
            <span className="muted">W</span>
            <Button disabled={busy || !changed || !inRange} onClick={() => apply(shown)}>Set limit</Button>
            {target !== null || !atDefault ? (
              <Button kind="ghost" disabled={busy} title="Sets the card's own limit and removes it from the startup task" onClick={() => apply(null)}>
                Back to default ({watts(card.defaultW)})
              </Button>
            ) : null}
          </div>
          <div className="muted small">
            {target !== null
              ? `Set in basaltctl to ${watts(target)}; the startup task sets it again after every Windows start.`
              : atDefault
                ? 'The card runs at its own limit.'
                : `Set outside basaltctl (by hand or another program). Windows goes back to ${watts(card.defaultW)} at the next restart unless you set it here.`}
          </div>
          {shown !== null && !inRange ? <div className="note warn">This card takes {watts(card.minW)} to {watts(card.maxW)}.</div> : null}
        </>
      )}
      {alert ? <AlertNote alert={alert} onApply={target !== null ? () => apply(target) : null} busy={busy} /> : null}
      {busy ? <div className="muted small">Waiting for Windows… confirm its prompt to go on.</div> : null}
      {result ? <div className={`note ${result.kind === 'ok' ? 'ok' : result.kind === 'err' ? 'err' : ''}`}>{result.text}</div> : null}
    </div>
  )
}

function AlertNote({ alert, onApply, busy }: { alert: PowerAlert; onApply: (() => void) | null; busy: boolean }): React.JSX.Element {
  const since = new Date(alert.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (alert.kind === 'over') {
    return (
      <div className="note warn">
        Since {since} the card has drawn {alert.drawW} W on average, clearly over its {alert.targetW} W limit. The driver should hold it there; another program
        or a driver problem may be overriding the limit.
      </div>
    )
  }
  return (
    <div className="note warn">
      Since {since} the card is limited to {watts(alert.limitW)}, not the {alert.targetW} W set here (a driver update, or another program, may have changed it).{' '}
      {onApply ? <Button kind="ghost" disabled={busy} onClick={onApply}>Set {alert.targetW} W again</Button> : null}
    </div>
  )
}
