import { useEffect, useState } from 'react'
import type { BasaltInstall, PowerAlert } from '@shared/ipc'
import mark from '../assets/basalt-mark.svg'
import { STATUS_TEXT } from '../features/ServerPage'
import { basaltNewer, useApp, useSettingsMarks } from '../store'

export const MARK_TITLE = { fail: 'A startup check found a problem', warn: 'A startup check has a warning', update: 'A new version is available' } as const

export type PageId = 'server' | 'profiles' | 'models' | 'clients' | 'energy' | 'settings' | 'guide'
/** The parts of the Settings page, each with its own entry in its side menu. */
export type SettingsTab = 'general' | 'checks' | 'updates' | 'handoff' | 'network' | 'diagnostics'
/** Where a link goes: a page, or a part of Settings. */
export type Target = PageId | `settings:${SettingsTab}`

const PAGES: { id: PageId; label: string }[] = [
  { id: 'server', label: 'Server' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'models', label: 'Models' },
  { id: 'clients', label: 'Clients' },
  { id: 'energy', label: 'Energy' },
  { id: 'settings', label: 'Settings' }
]

interface Props {
  page: PageId
  onPage(target: Target): void
  install: BasaltInstall | null
  configured: boolean
  onTour(): void
  onSetup(): void
  onReport(): void
}

export function TitleBar({ page, onPage, install, configured, onTour, onSetup, onReport }: Props): React.JSX.Element {
  const server = useApp((s) => s.server)
  const basaltUpdate = useApp((s) => s.basaltUpdate)
  const diag = useApp((s) => s.diag)
  const powerAlerts = useApp((s) => s.powerAlerts)
  const settingsMark = useSettingsMarks(install?.version ?? null).page
  const [help, setHelp] = useState(false)

  useEffect(() => {
    if (!help) return
    const close = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('.help')) setHelp(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [help])

  const pick = (fn: () => void): void => {
    setHelp(false)
    fn()
  }
  return (
    <header className="titlebar">
      <div className="brand">
        <img src={mark} alt="" />
        basaltctl
      </div>
      <span className="sep" />
      <InstallState install={install} configured={configured} newer={basaltNewer(basaltUpdate, install?.version ?? null)} onUpdates={() => onPage('settings:updates')} />
      {server ? (
        <button className="server-chip" onClick={() => onPage('server')}>
          <span className={`dot ${server.status}`} />
          {STATUS_TEXT[server.status]}
          {server.status === 'starting' && server.loadPercent !== null ? ` ${Math.round(server.loadPercent)}%` : ''}
          {server.profileName && server.status !== 'stopped' ? <span className="muted"> · {server.profileName}</span> : null}
        </button>
      ) : null}
      {diag?.on && diag.code ? (
        <button className="diag-chip" onClick={() => onPage('settings:diagnostics')} title={`Detailed logs go to the developer (${diag.code.host}) as ${diag.code.name} until ${diag.code.exp}. Click to see or turn off.`}>
          Diagnostics on
        </button>
      ) : null}
      {powerAlerts.length ? <PowerChip alerts={powerAlerts} onClick={() => onPage('energy')} /> : null}
      <nav className="nav">
        {PAGES.map((p) => (
          <button key={p.id} aria-current={p.id === page ? 'page' : undefined} onClick={() => onPage(p.id)} title={p.id === 'settings' && settingsMark ? MARK_TITLE[settingsMark] : undefined}>
            {p.label}
            {p.id === 'settings' && settingsMark ? <span className={`nav-badge ${settingsMark}`} aria-label={MARK_TITLE[settingsMark]} /> : null}
            {p.id === 'energy' && powerAlerts.length ? <span className="nav-badge warn" aria-label="A GPU power limit warning" /> : null}
          </button>
        ))}
      </nav>
      <div className="help">
        <button className={`help-btn${help || page === 'guide' ? ' on' : ''}`} aria-label="Help" title="Help" onClick={() => setHelp(!help)}>?</button>
        {help ? (
          <div className="help-menu" role="menu">
            <button role="menuitem" onClick={() => pick(onTour)}>Show me around<span className="muted">A short tour of the pages</span></button>
            <button role="menuitem" onClick={() => pick(() => onPage('guide'))}>Guide<span className="muted">How everything works</span></button>
            <button role="menuitem" onClick={() => pick(onSetup)}>Run setup again<span className="muted">Find Basalt, requirements, a model</span></button>
            <button role="menuitem" onClick={() => pick(onReport)}>Report a problem<span className="muted">Collect the details and save them</span></button>
          </div>
        ) : null}
      </div>
    </header>
  )
}

/** The power watchdog's warning, in view on every page while it lasts. */
function PowerChip({ alerts, onClick }: { alerts: PowerAlert[]; onClick: () => void }): React.JSX.Element {
  const a = alerts[0]!
  const card = a.name || `GPU ${a.index}`
  const title = a.kind === 'over'
    ? `${card} drew ${a.drawW} W on average, over its ${a.targetW} W limit. Click for the Energy page.`
    : `${card} is limited to ${a.limitW ?? '?'} W, not the ${a.targetW} W set in basaltctl. Click to set it again.`
  return (
    <button className="power-chip" onClick={onClick} title={title}>
      {a.kind === 'over' ? 'GPU over power limit' : 'GPU power limit not in place'}
    </button>
  )
}

function InstallState({ install, configured, newer, onUpdates }: Pick<Props, 'install' | 'configured'> & { newer: string | null; onUpdates: () => void }): React.JSX.Element {
  if (!configured) return <span className="install"><span className="state">No Basalt folder set</span></span>
  if (!install) return <span className="install"><span className="state">Checking…</span></span>
  if (install.version) {
    return (
      <span className="install">
        Basalt <span className="state ok">· {install.version}</span>
        {newer ? <button className="update-mark" onClick={onUpdates} title="Open Settings → Updates">v{newer} available</button> : null}
      </span>
    )
  }
  return (
    <span className="install">
      Basalt <span className="state err">· {install.found ? 'cannot start' : 'not found'}</span>
    </span>
  )
}
