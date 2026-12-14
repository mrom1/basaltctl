import { useEffect, useState } from 'react'
import type { ProblemReport } from '@shared/ipc'
import { Button, errorText } from '../components/ui'
import { setOverlay, useApp } from '../store'

/**
 * Report a problem: the user describes it, basaltctl collects the state and the end of its log, and the
 * whole report is shown before anything happens with it. Then: a GitHub issue (the file is saved to
 * Downloads to attach), a file to send some other way, or, with diagnostics on, straight to the developer.
 */
export function ReportDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const diag = useApp((s) => s.diag)
  const [what, setWhat] = useState('')
  const [expected, setExpected] = useState('')
  const [contact, setContact] = useState('')
  const [report, setReport] = useState<ProblemReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setOverlay(true)
    return () => setOverlay(false)
  }, [])

  const run = async (job: () => Promise<void>): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      await job()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="report">
      <div className="report-inner">
        <h1 className="setup-title">Report a problem</h1>
        {!report ? (
          <>
            <p className="lede">
              Describe what happened. basaltctl then adds what helps to find the cause: versions, Windows and GPU, the checks, the server's state and its last
              output, the settings and the end of basaltctl's log. Keys, tokens, your user name in paths, e-mail and network addresses are removed. You see
              the whole report before it goes anywhere.
            </p>
            <label className="report-field">
              <span className="label">What happened</span>
              <textarea className="input" rows={5} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="e.g. I started the Full speed profile and Basalt stopped after loading 80%." />
            </label>
            <label className="report-field">
              <span className="label">What you expected</span>
              <textarea className="input" rows={2} value={expected} onChange={(e) => setExpected(e.target.value)} />
            </label>
            <label className="report-field">
              <span className="label">Contact (optional)</span>
              <input className="input" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="e.g. your Discord or GitHub name, if you want an answer" />
            </label>
            {error ? <div className="banner err">{error}</div> : null}
            <div className="setup-nav">
              <Button kind="ghost" onClick={onClose}>Cancel</Button>
              <Button disabled={busy || !what.trim()} onClick={() => run(async () => setReport(await window.api.buildReport({ what, expected, contact })))}>
                {busy ? 'Collecting…' : 'Collect report'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="lede">
              This is the whole report <span className="mono">{report.id}</span>, exactly as it would be saved or sent. Nothing has left this PC yet.
            </p>
            <pre className="report-preview">{report.text}</pre>
            {error ? <div className="banner err">{error}</div> : null}
            {done ? <div className="note ok">{done}</div> : null}
            <div className="row wrap" style={{ marginTop: 16 }}>
              <Button disabled={busy} title="Saves the report to Downloads and opens a new issue on GitHub with the summary filled in; you attach the file there."
                onClick={() => run(async () => {
                  const path = await window.api.openReportIssue(report)
                  setDone(`Saved to ${path}. A GitHub issue opened in your browser: drag the file into it, then submit.`)
                })}>Open a GitHub issue</Button>
              <Button kind="ghost" disabled={busy} onClick={() => run(async () => {
                const path = await window.api.saveReport(report)
                if (path) setDone(`Saved to ${path}.`)
              })}>Save as file…</Button>
              {diag?.on && diag.code ? (
                <Button kind="ghost" disabled={busy} title={`Diagnostics are on: sends the report to ${diag.code.host} with your logs.`}
                  onClick={() => run(async () => {
                    await window.api.sendReport(report)
                    setDone(`Sent as ${report.id}. Quote this id when you talk to the developer.`)
                  })}>Send to the developer</Button>
              ) : null}
              <span className="grow" />
              <Button kind="ghost" onClick={() => {
                setReport(null)
                setDone(null)
              }}>Back</Button>
              <Button kind="ghost" onClick={onClose}>Close</Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
