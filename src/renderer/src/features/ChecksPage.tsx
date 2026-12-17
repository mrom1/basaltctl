import { useEffect, useState } from 'react'
import type { CheckResult } from '@shared/ipc'
import { CheckList } from '../components/CheckList'
import { Button, Section, Select } from '../components/ui'
import { setChecks, useApp } from '../store'

export function ChecksPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [profileId, setProfileId] = useState<string | null>(null)
  const [results, setResults] = useState<CheckResult[] | null>(null)
  const [running, setRunning] = useState(false)

  const id = profileId ?? settings?.activeProfileId ?? settings?.profiles[0]?.id ?? null

  const runAll = async (): Promise<void> => {
    setRunning(true)
    try {
      const r = await window.api.runChecks(id)
      setResults(r)
      // The tab's mark follows the active profile only.
      if (id === settings?.activeProfileId) setChecks(r)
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
      <CheckList results={results} onRecheck={runAll} />
    </Section>
  )
}
