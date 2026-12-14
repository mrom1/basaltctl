import { useCallback, useEffect, useState } from 'react'
import type { AppInfo, BasaltInstall } from '@shared/ipc'
import type { Settings, SettingsPatch } from '@shared/settings'
import { StatusBar } from './components/StatusBar'
import { TitleBar, type PageId } from './components/TitleBar'
import { PlannedPage } from './features/PlannedPage'
import { SettingsPage } from './features/SettingsPage'

export function App(): React.JSX.Element | null {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [install, setInstall] = useState<BasaltInstall | null>(null)
  const [page, setPage] = useState<PageId>('server')

  useEffect(() => {
    void Promise.all([window.api.appInfo(), window.api.getSettings()]).then(([i, s]) => {
      setInfo(i)
      setSettings(s)
      if (!s.basaltDir) setPage('settings')
    })
  }, [])

  useEffect(() => {
    if (!settings?.basaltDir) {
      setInstall(null)
      return
    }
    let current = true
    void window.api.inspectBasalt(settings.basaltDir).then((r) => current && setInstall(r))
    return () => {
      current = false
    }
  }, [settings?.basaltDir])

  const update = useCallback(async (patch: SettingsPatch) => {
    setSettings(await window.api.updateSettings(patch))
  }, [])

  if (!info || !settings) return null

  return (
    <div className="shell">
      <TitleBar page={page} onPage={setPage} install={install} configured={settings.basaltDir !== null} />
      <main className="page">
        {info.warnings.map((w) => (
          <div className="banner" key={w}>{w}</div>
        ))}
        {page === 'settings' ? (
          <SettingsPage settings={settings} install={install} onUpdate={update} />
        ) : (
          <PlannedPage page={page} />
        )}
      </main>
      <StatusBar info={info} />
    </div>
  )
}
