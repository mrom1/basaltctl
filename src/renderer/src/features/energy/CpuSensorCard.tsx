import { useCallback, useEffect, useState } from 'react'
import type { CpuSensorInfo } from '@shared/ipc'
import { Button } from '../../components/ui'

const DISMISS_KEY = 'basaltctl.cpuCardDismissed'

/** Polls the CPU sensor info on mount and every 5 s; refresh() re-reads it immediately. */
export function useCpuSensor(): { info: CpuSensorInfo | null; refresh(): void } {
  const [info, setInfo] = useState<CpuSensorInfo | null>(null)
  useEffect(() => {
    let live = true
    const load = (): void => void window.api.cpuSensor().then((i) => live && setInfo(i))
    load()
    const t = setInterval(load, 5000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  const refresh = useCallback(() => void window.api.cpuSensor().then(setInfo), [])
  return { info, refresh }
}

/** The CPU power offer: a card while the sensor is missing or broken, hidden once it works. */
export function CpuSensorCard(): React.JSX.Element | null {
  const { info, refresh } = useCpuSensor()
  const [busy, setBusy] = useState<'install' | 'uninstall' | null>(null)
  const [result, setResult] = useState<{ kind: 'ok' | 'err' | 'cancelled'; text: string } | null>(null)
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1')

  if (!info || !info.available) return null
  if (info.installed && info.running && info.watts !== null && !info.outdated) return null
  if (!info.installed && dismissed) return null

  const run = async (what: 'install' | 'uninstall'): Promise<void> => {
    setBusy(what)
    setResult(null)
    const res = what === 'install' ? await window.api.installCpuSensor() : await window.api.uninstallCpuSensor()
    setBusy(null)
    if (res.cancelled) setResult({ kind: 'cancelled', text: 'Nothing was changed.' })
    else if (res.error) setResult({ kind: 'err', text: res.error })
    else {
      refresh()
      if (what === 'install') setResult({ kind: 'ok', text: 'CPU power is measured from now on.' })
    }
  }

  const waiting = busy ? <div className="muted small">Waiting for Windows… confirm the prompt to go on.</div> : null
  const note = result ? (
    <div className={`note ${result.kind === 'ok' ? 'ok' : result.kind === 'err' ? 'err' : ''}`}>{result.text}</div>
  ) : null

  if (!info.installed) {
    return (
      <div className="energy-cpu">
        <h3>Measure CPU power too</h3>
        <p className="muted">
          Only the GPU is counted now, yet the CPU draws a good share as well. Windows lets only programs with administrator rights read the CPU's power, so
          basaltctl installs a small helper for it: the signed PawnIO driver (also used by LibreHardwareMonitor and FanControl) and a background service that
          reads the CPU's power and nothing else. Windows asks you once; after that it works on its own, and you can remove it here at any time.
        </p>
        {note}
        {waiting}
        <div className="row">
          <Button disabled={busy !== null} onClick={() => void run('install')}>Measure CPU power</Button>
          <Button kind="ghost" disabled={busy !== null} onClick={() => {
            localStorage.setItem(DISMISS_KEY, '1')
            setDismissed(true)
          }}>Not now</Button>
        </div>
      </div>
    )
  }

  if (info.outdated) {
    return (
      <div className="energy-cpu">
        <p className="muted">This basaltctl brings a newer CPU sensor.</p>
        {note}
        {waiting}
        <div className="row">
          <Button disabled={busy !== null} onClick={() => void run('install')}>Update</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="energy-cpu">
      <div className="note warn">The CPU sensor is installed but has no reading{info.error ? `: ${info.error}` : '.'}</div>
      {note}
      {waiting}
      <div className="row">
        <Button disabled={busy !== null} onClick={() => void run('install')}>Install again</Button>
        <Button kind="ghost" disabled={busy !== null} onClick={() => void run('uninstall')}>Remove</Button>
      </div>
    </div>
  )
}

/** The compact CPU sensor control shown inside the setup form's edit mode. */
export function CpuSensorControl(): React.JSX.Element | null {
  const { info } = useCpuSensor()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ kind: 'ok' | 'err' | 'cancelled'; text: string } | null>(null)
  if (!info) return null

  const run = async (): Promise<void> => {
    setBusy(true)
    setResult(null)
    const res = info.installed ? await window.api.uninstallCpuSensor() : await window.api.installCpuSensor()
    setBusy(false)
    if (res.cancelled) setResult({ kind: 'cancelled', text: 'Nothing was changed.' })
    else if (res.error) setResult({ kind: 'err', text: res.error })
    else setResult({ kind: 'ok', text: info.installed ? 'The CPU sensor is removed.' : 'CPU power is measured from now on.' })
  }

  if (info.installed) {
    return (
      <div className="row">
        <span className="muted small">CPU sensor installed</span>
        <Button kind="ghost" disabled={busy} onClick={() => void run()}>Remove the CPU sensor</Button>
        {result ? <div className={`note ${result.kind === 'ok' ? 'ok' : result.kind === 'err' ? 'err' : ''}`}>{result.text}</div> : null}
        {busy ? <div className="muted small">Waiting for Windows… confirm the prompt to go on.</div> : null}
      </div>
    )
  }

  if (!info.available) return null
  return (
    <div className="row">
      <Button kind="ghost" disabled={busy} onClick={() => {
        localStorage.removeItem(DISMISS_KEY)
        void run()
      }}>Measure CPU power</Button>
      {result ? <div className={`note ${result.kind === 'ok' ? 'ok' : result.kind === 'err' ? 'err' : ''}`}>{result.text}</div> : null}
      {busy ? <div className="muted small">Waiting for Windows… confirm the prompt to go on.</div> : null}
    </div>
  )
}
