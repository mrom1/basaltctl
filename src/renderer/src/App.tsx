import { useCallback, useEffect, useState } from 'react'
import type { AppInfo, BasaltInstall } from '@shared/ipc'
import { StatusBar } from './components/StatusBar'
import { TitleBar, type PageId } from './components/TitleBar'
import { ChecksPage } from './features/ChecksPage'
import { ClientsPage } from './features/ClientsPage'
import { EnergyPage } from './features/EnergyPage'
import { GuidePage } from './features/GuidePage'
import { ModelsPage } from './features/ModelsPage'
import { ProfilesPage } from './features/ProfilesPage'
import { ReportDialog } from './features/ReportDialog'
import { ServerPage } from './features/ServerPage'
import { SettingsPage } from './features/SettingsPage'
import { Setup } from './features/Setup'
import { Tour } from './features/Tour'
import { UpdatesPage } from './features/UpdatesPage'
import { getApp, startStore, useApp } from './store'

export function App(): React.JSX.Element | null {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [install, setInstall] = useState<BasaltInstall | null>(null)
  const [page, setPage] = useState<PageId>('server')
  const [installTick, setInstallTick] = useState(0)
  const [setup, setSetup] = useState(false)
  const [tour, setTour] = useState(false)
  const [reporting, setReporting] = useState(false)
  const settings = useApp((s) => s.settings)
  const basaltDir = settings?.basaltDir ?? null

  // Which page the user was on is part of the log: it helps to follow what happened before a problem.
  useEffect(() => window.api.logUi('info', 'ui.page', page), [page])

  useEffect(() => {
    void Promise.all([window.api.appInfo(), startStore()]).then(([i]) => {
      setInfo(i)
      // The setup opens by itself until it was finished or skipped once, unless the app already has
      // what it needs (an existing install that predates the setup).
      const s = getApp().settings
      if (s && !s.app.setupDone && !(s.basaltDir && s.profiles.length)) setSetup(true)
    })
  }, [])

  useEffect(() => {
    if (!basaltDir) {
      setInstall(null)
      return
    }
    let current = true
    void window.api.inspectBasalt(basaltDir).then((r) => current && setInstall(r))
    return () => {
      current = false
    }
  }, [basaltDir, installTick])

  const refreshInstall = useCallback(() => setInstallTick((n) => n + 1), [])

  // The title bar stays usable above the setup and a problem report: going to a page leaves them, rather
  // than changing the page hidden underneath.
  const go = (p: PageId): void => {
    setSetup(false)
    setReporting(false)
    setPage(p)
  }

  if (!info || !settings) return null

  return (
    <div className="shell">
      <TitleBar
        page={page}
        onPage={go}
        install={install}
        configured={basaltDir !== null} onTour={() => setTour(true)} onSetup={() => setSetup(true)} onReport={() => setReporting(true)} />
      <main className={`page${page === 'server' ? ' page-server' : ''}${page === 'profiles' ? ' page-split' : ''}${page === 'guide' ? ' page-split' : ''}`}>
        {info.warnings.map((w) => (
          <div className="banner" key={w}>{w}</div>
        ))}
        {page === 'server' ? <ServerPage onNavigate={setPage} /> : null}
        {page === 'profiles' ? <ProfilesPage /> : null}
        {page === 'models' ? <ModelsPage /> : null}
        {page === 'checks' ? <ChecksPage /> : null}
        {page === 'updates' ? <UpdatesPage onInstalled={refreshInstall} /> : null}
        {page === 'energy' ? <EnergyPage /> : null}
        {page === 'clients' ? <ClientsPage /> : null}
        {page === 'settings' ? <SettingsPage install={install} info={info} onReport={() => setReporting(true)} /> : null}
        {page === 'guide' ? <GuidePage onTour={() => setTour(true)} onSetup={() => setSetup(true)} /> : null}
      </main>
      <StatusBar info={info} onUpdates={() => go('updates')} />
      {setup ? (
        <Setup
          onClose={() => {
            setSetup(false)
            refreshInstall()
            setPage('server')
          }}
          onTour={() => setTour(true)}
        />
      ) : null}
      {tour ? <Tour onPage={setPage} onClose={() => setTour(false)} /> : null}
      {reporting ? <ReportDialog onClose={() => setReporting(false)} /> : null}
    </div>
  )
}
