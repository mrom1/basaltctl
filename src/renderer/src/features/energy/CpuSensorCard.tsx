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

/**
 * Whether the CPU's power is measured, always in view, with the way to change it. Measuring is the user's choice: the
 * card explains why Windows asks for administrator rights before anything asks; once declined ("Not now") it shrinks
 * to one line that opens the explanation again. While it is measured, one line says so and offers to remove it.
 */
export function CpuSensorCard(): React.JSX.Element | null {
  const { info, refresh } = useCpuSensor()
  const [busy, setBusy] = useState<'install' | 'uninstall' | null>(null)
  const [result, setResult] = useState<{ kind: 'ok' | 'err' | 'cancelled'; text: string } | null>(null)
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === '1')

  // A dev run without `npm run sensors` has nothing to install.
  if (!info || !info.available) return null

  const run = async (what: 'install' | 'uninstall'): Promise<void> => {
    setBusy(what)
    setResult(null)
    const res = what === 'install' ? await window.api.installCpuSensor() : await window.api.uninstallCpuSensor()
    setBusy(null)
    if (res.cancelled) setResult({ kind: 'cancelled', text: 'Nothing was changed.' })
    else if (res.error) setResult({ kind: 'err', text: res.error })
    else {
      refresh()
      setResult({ kind: 'ok', text: what === 'install' ? 'CPU power is measured from now on.' : 'The CPU sensor is removed; only the GPU is counted again.' })
    }
  }

  const waiting = busy ? <div className="muted small">Waiting for Windows… confirm its prompt to go on.</div> : null
  const note = result ? (
    <div className={`note ${result.kind === 'ok' ? 'ok' : result.kind === 'err' ? 'err' : ''}`}>{result.text}</div>
  ) : null

  if (info.installed && info.running && info.watts !== null && !info.outdated) {
    return (
      <div className="energy-cpu-line">
        <span className="muted">
          CPU power is measured by basaltctl's sensor service (PawnIO driver){info.vendor ? `, ${info.vendor === 'amd' ? 'AMD' : 'Intel'} package` : ''}: now {Math.round(info.watts)} W.
        </span>
        <Button kind="ghost" disabled={busy !== null} title="Removes the sensor service; Windows asks for administrator rights." onClick={() => void run('uninstall')}>Stop measuring</Button>
        {waiting}
        {note}
      </div>
    )
  }

  if (!info.installed) {
    if (dismissed) {
      return (
        <div className="energy-cpu-line">
          <span className="muted">CPU power is not measured; only the GPU is counted.</span>
          <Button kind="ghost" onClick={() => {
            localStorage.removeItem(DISMISS_KEY)
            setDismissed(false)
          }}>Measure CPU power…</Button>
          {note}
        </div>
      )
    }
    return (
      <div className="energy-cpu">
        <h3>Measure CPU power too</h3>
        <p className="muted">
          Only the GPU is counted now, yet the CPU draws a good share as well. Windows lets only programs with administrator rights read the CPU's power, so
          basaltctl installs a small helper for it: the signed PawnIO driver (also used by LibreHardwareMonitor and FanControl) and a background service that
          reads the CPU's power and nothing else. Windows asks you once; after that it works on its own, and you can stop it here at any time.
        </p>
        {note}
        {waiting}
        <div className="row">
          <Button disabled={busy !== null} onClick={() => void run('install')}>Measure CPU power</Button>
          <Button kind="ghost" disabled={busy !== null} onClick={() => {
            localStorage.setItem(DISMISS_KEY, '1')
            setDismissed(true)
            setResult(null)
          }}>Not now</Button>
        </div>
      </div>
    )
  }

  if (info.outdated) {
    return (
      <div className="energy-cpu">
        <p className="muted">This basaltctl brings a newer CPU sensor. Updating it asks Windows for administrator rights once more.</p>
        {note}
        {waiting}
        <div className="row">
          <Button disabled={busy !== null} onClick={() => void run('install')}>Update</Button>
          <Button kind="ghost" disabled={busy !== null} onClick={() => void run('uninstall')}>Stop measuring</Button>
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
        <Button kind="ghost" disabled={busy !== null} onClick={() => void run('uninstall')}>Stop measuring</Button>
      </div>
    </div>
  )
}
