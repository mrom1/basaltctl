import { useEffect, useState } from 'react'
import type { CheckResult } from '@shared/ipc'
import { Button, errorText, Progress, Section, Select } from '../components/ui'
import { clearTask, useApp, useTaskLines } from '../store'

const MARK: Record<CheckResult['status'], string> = { ok: 'OK', warn: 'Warning', fail: 'Problem', info: 'Info' }

export function ChecksPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const task = useApp((s) => s.tasks['fix'])
  const lines = useTaskLines('fix')
  const [profileId, setProfileId] = useState<string | null>(null)
  const [results, setResults] = useState<CheckResult[] | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const id = profileId ?? settings?.activeProfileId ?? settings?.profiles[0]?.id ?? null

  const runAll = async (): Promise<void> => {
    setRunning(true)
    try {
      setResults(await window.api.runChecks(id))
    } finally {
      setRunning(false)
    }
  }

  useEffect(() => {
    void runAll()
    // Run once on open and when the profile changes.
  }, [id])

  if (!settings) return <div />
  const problems = results?.filter((r) => r.status === 'fail').length ?? 0

  return (
    <Section
      label={<>Startup checks{results ? <span className={problems ? 'err-text' : 'ok-text'}> · {problems ? `${problems} problem${problems > 1 ? 's' : ''}` : 'ready to start'}</span> : null}</>}
      aside={
        <div className="row">
          {settings.profiles.length ? (
            <Select value={id ?? ''} options={settings.profiles.map((p) => ({ value: p.id, label: p.name }))} onChange={setProfileId} />
          ) : null}
          <Button onClick={runAll} disabled={running}>{running ? 'Checking…' : 'Check again'}</Button>
        </div>
      }
    >
      <p className="lede">What Basalt needs before it can start, checked against this PC. Run before the first start, after a driver or Basalt update, and when a start fails.</p>
      {error ? <div className="banner err">{error}</div> : null}
      {task && !task.done ? (
        <>
          <Progress task={task} />
          <pre className="code tail">{lines.slice(-10).join('\n')}</pre>
        </>
      ) : null}
      {task?.done && task.error ? <div className="banner err">{task.error}</div> : null}
      <div className="checks">
        {results?.map((r, i) => (
          <div key={`${r.id}-${i}`} className={`check ${r.status}`}>
            <span className={`check-mark ${r.status}`}>{MARK[r.status]}</span>
            <div className="check-body">
              <div className="check-label">{r.label}</div>
              <div className="check-detail">{r.detail}</div>
            </div>
            {r.fix ? (
              <Button kind={r.status === 'fail' ? 'accent' : 'ghost'} disabled={!!task && !task.done} onClick={async () => {
                setError(null)
                clearTask('fix')
                try {
                  await window.api.runFix(r.fix as string)
                } catch (e) {
                  setError(errorText(e))
                }
                await runAll()
              }}>{r.fixLabel}</Button>
            ) : null}
          </div>
        ))}
      </div>
    </Section>
  )
}
