import { useState } from 'react'
import type { DiagCodeInfo } from '@shared/ipc'
import { useApp } from '../store'
import { Button, errorText, Section } from './ui'

const when = (t: number | null): string => (t ? new Date(t).toLocaleString() : 'not yet')

/**
 * The local log every install keeps, problem reports, and diagnostics: detailed logs sent to the developer,
 * only after pasting a code from them and confirming what it does.
 */
export function DiagnosticsSection({ onReport }: { onReport: () => void }): React.JSX.Element {
  const diag = useApp((s) => s.diag)
  const [text, setText] = useState('')
  const [pending, setPending] = useState<DiagCodeInfo | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!diag) return <Section label="Diagnostics"><div className="muted">…</div></Section>

  const check = async (): Promise<void> => {
    setError(null)
    try {
      setPending(await window.api.inspectDiagCode(text))
    } catch (e) {
      setPending(null)
      setError(errorText(e))
    }
  }

  const turnOn = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.api.enableDiag(text)
      setText('')
      setPending(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const s = diag.stats
  return (
    <Section label={<>Logs and diagnostics{diag.on ? <span className="accent"> · diagnostics on</span> : null}</>}>
      <p className="lede">
        basaltctl keeps a log on this PC, with private parts removed (keys, tokens, your user name in paths, e-mail and network addresses). Nothing is sent
        anywhere unless you send a problem report, or turn on diagnostics with a code from the developer.
      </p>
      <div className="row wrap">
        <Button onClick={onReport}>Report a problem</Button>
        <Button kind="ghost" onClick={() => window.api.openPath(diag.logDir)}>Open log folder</Button>
      </div>

      {diag.offReason ? <div className="banner" style={{ marginTop: 18 }}>Diagnostics turned off: {diag.offReason}</div> : null}

      {diag.on && diag.code ? (
        <div className="diag-box">
          <div>
            Detailed logs go to <span className="mono">{diag.code.host}</span> as <b>{diag.code.name}</b>, until <b>{diag.code.exp}</b>.
          </div>
          <div className="muted small mono" style={{ marginTop: 6 }}>
            {s ? `${s.sent} sent · ${s.queued} waiting · ${s.dropped} dropped · last sent ${when(s.lastSentAt)}` : ''}
          </div>
          {s?.lastError ? <div className="note warn">{s.lastError}</div> : null}
          <div className="row wrap" style={{ marginTop: 12 }}>
            <Button kind="ghost" onClick={async () => setSent(sent === null ? (await window.api.diagSentText()) || '(nothing sent yet)' : null)}>
              {sent === null ? 'Show what was sent' : 'Hide what was sent'}
            </Button>
            <Button kind="ghost" onClick={() => window.api.openPath(diag.sentFile.replace(/[\\/][^\\/]+$/, ''))}>Open the sent copy</Button>
            <Button kind="danger" onClick={() => window.api.disableDiag()}>Turn off</Button>
          </div>
          {sent !== null ? <pre className="report-preview">{sent}</pre> : null}
          <p className="muted small">Turning off stops sending at once and deletes what has not been sent yet.</p>
        </div>
      ) : (
        <div className="diag-box">
          <div className="small">Got a diagnostics code from the developer? Paste it here. You see what it does before anything is turned on.</div>
          <textarea className="input mono" rows={3} value={text} placeholder="diag1.…" onChange={(e) => {
            setText(e.target.value)
            setPending(null)
            setError(null)
          }} />
          {error ? <div className="note err">{error}</div> : null}
          {!pending ? (
            <div className="row" style={{ marginTop: 10 }}>
              <Button kind="ghost" disabled={!text.trim()} onClick={check}>Check code</Button>
            </div>
          ) : (
            <div className="diag-confirm">
              <div className="label" style={{ marginBottom: 10 }}>Turn on diagnostics?</div>
              <p>
                basaltctl will send detailed logs to the developer's log store <span className="mono">{pending.host}</span> (dataset{' '}
                <span className="mono">{pending.dataset}</span>) as <b>{pending.name}</b>, until <b>{pending.exp}</b> or until you turn it off.
              </p>
              <ul className="setup-list">
                <li><b>Sent:</b> what basaltctl does (pages, actions, errors), Basalt's output, server starts and stops, downloads, versions, Windows and GPU, and a GPU reading once a minute (VRAM, load, power).</li>
                <li><b>Never sent:</b> prompts and replies, file contents, window titles, keys and tokens. Your user name in paths, e-mail and network addresses are removed first.</li>
                <li>The log store keeps them up to 30 days. A copy of everything sent stays on this PC, so you can check it.</li>
              </ul>
              <div className="row">
                <Button disabled={busy} onClick={turnOn}>{busy ? 'Turning on…' : 'Turn on'}</Button>
                <Button kind="ghost" onClick={() => setPending(null)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
