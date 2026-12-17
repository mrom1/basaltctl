import { useEffect, useState } from 'react'
import type { PreviousInstall, ReleaseInfo, UpdateCheck, UpdateResult } from '@shared/ipc'
import { Markdown } from '../components/Markdown'
import { Button, errorText, Progress, Section } from '../components/ui'
import { clearTask, setAppUpdate, setBasaltUpdate, useApp, useTaskLines } from '../store'

/** basaltctl's own updates, from its GitHub releases. */
function AppUpdateSection(): React.JSX.Element {
  const check = useApp((s) => s.appUpdate)
  const task = useApp((s) => s.tasks['app-update'])
  const server = useApp((s) => s.server)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showNotes, setShowNotes] = useState(false)

  const refresh = async (): Promise<void> => {
    setChecking(true)
    try {
      setAppUpdate(await window.api.checkAppUpdate())
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])

  const busy = !!task && !task.done
  const latest = check?.latest ?? null
  const running = server?.status === 'ready' || server?.status === 'starting'

  return (
    <Section label="basaltctl" aside={<Button kind="ghost" onClick={refresh} disabled={checking || busy}>{checking ? 'Checking…' : 'Check again'}</Button>}>
      <div className="kv-grid">
        <span className="muted">This version</span><span className="mono">v{check?.current ?? '…'}</span>
        <span className="muted">Latest</span>
        <span className="mono">{latest ? `v${latest.version} · ${new Date(latest.publishedAt).toLocaleDateString()}` : check?.error ? '–' : 'checking…'}</span>
      </div>
      {check?.error ? <div className="note warn">{check.error}</div> : null}
      {error ? <div className="banner err">{error}</div> : null}
      {check && latest && !check.newer ? <div className="note ok">basaltctl is up to date.</div> : null}
      {check?.newer && latest ? (
        <>
          {!check.canUpdate ? (
            <div className="note warn">This copy is not the portable exe, so it cannot replace itself. Get the new version from GitHub.</div>
          ) : null}
          {task ? <Progress task={task} /> : null}
          <div className="row" style={{ marginTop: 12 }}>
            {check.canUpdate && !check.downloaded ? (
              <Button disabled={busy} onClick={async () => {
                setError(null)
                clearTask('app-update')
                try {
                  setAppUpdate(await window.api.downloadAppUpdate())
                } catch (e) {
                  setError(errorText(e))
                }
              }}>Download v{latest.version}{latest.assetSize ? ` (${Math.round(latest.assetSize / 1048576)} MB)` : ''}</Button>
            ) : null}
            {check.canUpdate && check.downloaded ? (
              <Button onClick={() => window.api.restartToUpdate()}>Restart to update</Button>
            ) : null}
            <Button kind="ghost" onClick={() => window.api.openExternal(latest.url)}>GitHub</Button>
            {latest.notes ? <Button kind="ghost" onClick={() => setShowNotes(!showNotes)}>{showNotes ? 'Hide notes' : 'What\'s new'}</Button> : null}
          </div>
          {check.downloaded && running ? <div className="note">Basalt is running: it stops for the restart and starts again with the same profile.</div> : null}
          {showNotes ? <Markdown className="notes" text={latest.notes} /> : null}
        </>
      ) : null}
    </Section>
  )
}

function compare(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

export function UpdatesPage({ onInstalled }: { onInstalled: () => void }): React.JSX.Element {
  const task = useApp((s) => s.tasks['update'])
  const lines = useTaskLines('update')
  const fixTask = useApp((s) => s.tasks['fix'])
  const fixLines = useTaskLines('fix')
  const server = useApp((s) => s.server)
  const [check, setCheck] = useState<UpdateCheck | null>(null)
  const [previous, setPrevious] = useState<PreviousInstall | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The last update or rollback put its release in place, but pip could not follow. */
  const [packages, setPackages] = useState<UpdateResult | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [notes, setNotes] = useState<string | null>(null)

  const refresh = async (): Promise<void> => {
    const [c, p] = await Promise.all([window.api.checkUpdates(), window.api.previousInstall()])
    setCheck(c)
    // The title bar's mark follows this check too (it goes once the new release is installed).
    if (!c.error) setBasaltUpdate(c)
    setPrevious(p)
    setNotes((n) => n ?? c.newer[0]?.version ?? c.latest?.version ?? null)
  }
  useEffect(() => {
    void refresh()
  }, [])

  const busy = (!!task && !task.done) || retrying
  const run = async (job: () => Promise<UpdateResult>): Promise<void> => {
    setError(null)
    setPackages(null)
    setShowLog(false)
    clearTask('update')
    clearTask('fix')
    try {
      const result = await job()
      if (result.packagesError) setPackages(result)
      onInstalled()
    } catch (e) {
      setError(errorText(e))
    }
    await refresh()
  }
  const install = (r: ReleaseInfo): Promise<void> => run(() => window.api.installRelease(r.version))
  const retryPackages = async (): Promise<void> => {
    setRetrying(true)
    setShowLog(false)
    clearTask('fix')
    try {
      await window.api.runFix('install-venv')
      setPackages(null)
    } catch (e) {
      setPackages((p) => (p ? { ...p, packagesError: errorText(e) } : p))
    } finally {
      setRetrying(false)
    }
  }

  const running = server?.status === 'ready' || server?.status === 'starting'
  const installed = check?.installed ?? null
  // The output of the last pip run: the retry's when there was one, else the update's.
  const log = fixLines.length ? fixLines : lines
  const failed = !!error || !!packages

  return (
    <>
      <AppUpdateSection />
      <Section label="Basalt" aside={<Button kind="ghost" onClick={refresh} disabled={busy}>Check again</Button>}>
        <div className="kv-grid">
          <span className="muted">Installed</span><span className="mono">{installed ? `v${installed}` : 'unknown'}</span>
          <span className="muted">Latest</span><span className="mono">{check?.latest ? `v${check.latest.version} · ${new Date(check.latest.publishedAt).toLocaleDateString()}` : check?.error ? '–' : 'checking…'}</span>
          <span className="muted">Previous</span><span className="mono">{previous ? `v${previous.version} (kept for rollback)` : 'none'}</span>
        </div>
        {check?.error ? <div className="banner err">{check.error}</div> : null}
        {check && installed && check.newer.length === 0 && !check.error && !failed && !busy ? <div className="note ok">Basalt is up to date.</div> : null}
        {running && (check?.newer.length || previous) ? <div className="note warn">Basalt is running. Updating stops it and starts it again afterwards.</div> : null}
        {busy ? (
          <>
            <Progress task={retrying ? fixTask : task} />
            <pre className="code tail">{log.slice(-8).join('\n')}</pre>
          </>
        ) : null}
        {!busy && error ? <div className="note err">{error}</div> : null}
        {!busy && packages ? (
          <div className="note warn">
            Basalt v{packages.version} is installed, but its Python packages could not be updated: {packages.packagesError} Basalt may not start until they are.
          </div>
        ) : null}
        {!busy && failed && log.length ? (
          <div className="row" style={{ marginTop: 8 }}>
            {packages ? <Button onClick={retryPackages}>Retry the packages</Button> : null}
            <Button kind="ghost" onClick={() => setShowLog(!showLog)}>{showLog ? 'Hide output' : 'Show output'}</Button>
          </div>
        ) : null}
        {!busy && failed && showLog ? <pre className="code tail">{log.slice(-40).join('\n')}</pre> : null}
        <div className="row">
          {check?.newer[0] ? <Button disabled={busy} onClick={() => install(check.newer[0] as ReleaseInfo)}>Update to v{check.newer[0].version}</Button> : null}
          {previous ? <Button kind="ghost" disabled={busy} onClick={() => run(() => window.api.rollback())}>Go back to v{previous.version}</Button> : null}
        </div>
        <p className="muted small">
          An update downloads the Windows release, swaps bin, serve, tools, data and docs, and keeps .venv, your configs and models. The replaced version is kept for one-click rollback. When
          its pinned packages change (requirements.txt, or pyproject.toml from 0.8.0), the Python packages are updated too.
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
                {notes === r.version ? <Markdown className="notes" text={r.notes} /> : null}
              </div>
            )
          })}
        </div>
      </Section>
    </>
  )
}
