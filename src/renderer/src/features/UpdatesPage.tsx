import { useEffect, useState } from 'react'
import type { PreviousInstall, ReleaseInfo, UpdateCheck } from '@shared/ipc'
import { Button, errorText, Progress, Section } from '../components/ui'
import { clearTask, useApp, useTaskLines } from '../store'

function compare(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

export function UpdatesPage({ onInstalled }: { onInstalled: () => void }): React.JSX.Element {
  const task = useApp((s) => s.tasks['update'])
  const lines = useTaskLines('update')
  const server = useApp((s) => s.server)
  const [check, setCheck] = useState<UpdateCheck | null>(null)
  const [previous, setPrevious] = useState<PreviousInstall | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [notes, setNotes] = useState<string | null>(null)

  const refresh = async (): Promise<void> => {
    const [c, p] = await Promise.all([window.api.checkUpdates(), window.api.previousInstall()])
    setCheck(c)
    setPrevious(p)
    setNotes((n) => n ?? c.newer[0]?.version ?? c.latest?.version ?? null)
  }
  useEffect(() => {
    void refresh()
  }, [])

  const busy = !!task && !task.done
  const install = async (r: ReleaseInfo): Promise<void> => {
    setError(null)
    clearTask('update')
    try {
      await window.api.installRelease(r.version)
      onInstalled()
    } catch (e) {
      setError(errorText(e))
    }
    await refresh()
  }

  const running = server?.status === 'ready' || server?.status === 'starting'
  const installed = check?.installed ?? null

  return (
    <>
      <Section label="Basalt" aside={<Button kind="ghost" onClick={refresh} disabled={busy}>Check again</Button>}>
        <div className="kv-grid">
          <span className="muted">Installed</span><span className="mono">{installed ? `v${installed}` : 'unknown'}</span>
          <span className="muted">Latest</span><span className="mono">{check?.latest ? `v${check.latest.version} · ${new Date(check.latest.publishedAt).toLocaleDateString()}` : check?.error ? '–' : 'checking…'}</span>
          <span className="muted">Previous</span><span className="mono">{previous ? `v${previous.version} (kept for rollback)` : 'none'}</span>
        </div>
        {check?.error ? <div className="banner err">{check.error}</div> : null}
        {error ? <div className="banner err">{error}</div> : null}
        {check && installed && check.newer.length === 0 && !check.error ? <div className="note ok">Basalt is up to date.</div> : null}
        {running && (check?.newer.length || previous) ? <div className="note warn">Basalt is running. Updating stops it and starts it again afterwards.</div> : null}
        {task && task.task === 'update' ? (
          <>
            <Progress task={task} />
            {busy ? <pre className="code tail">{lines.slice(-8).join('\n')}</pre> : null}
          </>
        ) : null}
        <div className="row">
          {check?.newer[0] ? <Button disabled={busy} onClick={() => install(check.newer[0] as ReleaseInfo)}>Update to v{check.newer[0].version}</Button> : null}
          {previous ? <Button kind="ghost" disabled={busy} onClick={async () => {
            setError(null)
            clearTask('update')
            try {
              await window.api.rollback()
              onInstalled()
            } catch (e) {
              setError(errorText(e))
            }
            await refresh()
          }}>Go back to v{previous.version}</Button> : null}
        </div>
        <p className="muted small">
          An update downloads the Windows release, swaps bin, serve, tools, data and docs, and keeps .venv, your configs and models. The replaced version is kept for one-click rollback. When
          requirements.txt changes, the Python packages are updated too.
        </p>
      </Section>

      <Section label="Releases" aside={<Button kind="ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Only newer' : 'All recent'}</Button>}>
        <div className="releases">
          {(showAll ? check?.releases : check?.newer.length ? check.newer : check?.releases.slice(0, 1))?.map((r) => {
            const cmp = installed ? compare(r.version, installed) : 1
            return (
              <div key={r.version} className="release">
                <div className="release-head">
                  <button className="release-title" onClick={() => setNotes(notes === r.version ? null : r.version)}>
                    v{r.version}
                    <span className="muted small"> · {new Date(r.publishedAt).toLocaleDateString()}</span>
                    {cmp === 0 ? <span className="tag">installed</span> : null}
                  </button>
                  <div className="row">
                    <Button kind="ghost" onClick={() => window.api.openExternal(r.url)}>GitHub</Button>
                    {cmp !== 0 && r.assetUrl ? <Button kind={cmp > 0 ? 'accent' : 'ghost'} disabled={busy} onClick={() => install(r)}>{cmp > 0 ? 'Install' : 'Install older'}</Button> : null}
                  </div>
                </div>
                {notes === r.version ? <pre className="notes">{r.notes}</pre> : null}
              </div>
            )
          })}
        </div>
      </Section>
    </>
  )
}
