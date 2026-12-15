import { useEffect, useState } from 'react'
import type { BasaltInstall } from '@shared/ipc'
import mark from '../assets/basalt-mark.svg'
import { STATUS_TEXT } from '../features/ServerPage'
import { basaltNewer, useApp } from '../store'

export type PageId = 'server' | 'profiles' | 'models' | 'checks' | 'updates' | 'energy' | 'clients' | 'settings' | 'guide'

const PAGES: { id: PageId; label: string }[] = [
  { id: 'server', label: 'Server' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'models', label: 'Models' },
  { id: 'checks', label: 'Checks' },
  { id: 'updates', label: 'Updates' },
  { id: 'energy', label: 'Energy' },
  { id: 'clients', label: 'Clients' },
  { id: 'settings', label: 'Settings' }
]

interface Props {
  page: PageId
  onPage(page: PageId): void
  install: BasaltInstall | null
  configured: boolean
  onTour(): void
  onSetup(): void
  onReport(): void
}

export function TitleBar({ page, onPage, install, configured, onTour, onSetup, onReport }: Props): React.JSX.Element {
  const server = useApp((s) => s.server)
  const appUpdate = useApp((s) => s.appUpdate)
  const basaltUpdate = useApp((s) => s.basaltUpdate)
  const diag = useApp((s) => s.diag)
  const updates = !!appUpdate?.newer || basaltNewer(basaltUpdate, install?.version ?? null) !== null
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
      <InstallState install={install} configured={configured} newer={basaltNewer(basaltUpdate, install?.version ?? null)} onUpdates={() => onPage('updates')} />
      {server ? (
        <button className="server-chip" onClick={() => onPage('server')}>
          <span className={`dot ${server.status}`} />
          {STATUS_TEXT[server.status]}
          {server.status === 'starting' && server.loadPercent !== null ? ` ${Math.round(server.loadPercent)}%` : ''}
          {server.profileName && server.status !== 'stopped' ? <span className="muted"> · {server.profileName}</span> : null}
        </button>
      ) : null}
      {diag?.on && diag.code ? (
        <button className="diag-chip" onClick={() => onPage('settings')} title={`Detailed logs go to the developer (${diag.code.host}) as ${diag.code.name} until ${diag.code.exp}. Click to see or turn off.`}>
          Diagnostics on
        </button>
      ) : null}
      <nav className="nav">
        {PAGES.map((p) => (
          <button key={p.id} aria-current={p.id === page ? 'page' : undefined} onClick={() => onPage(p.id)} title={p.id === 'updates' && updates ? 'A new version is available' : undefined}>
            {p.label}
            {p.id === 'updates' && updates ? <span className="nav-badge" aria-label="update available" /> : null}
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

function InstallState({ install, configured, newer, onUpdates }: Pick<Props, 'install' | 'configured'> & { newer: string | null; onUpdates: () => void }): React.JSX.Element {
  if (!configured) return <span className="install"><span className="state">No Basalt folder set</span></span>
  if (!install) return <span className="install"><span className="state">Checking…</span></span>
  if (install.version) {
    return (
      <span className="install">
        Basalt <span className="state ok">· {install.version}</span>
        {newer ? <button className="update-mark" onClick={onUpdates} title="Open Updates">v{newer} available</button> : null}
      </span>
    )
  }
  return (
    <span className="install">
      Basalt <span className="state err">· {install.found ? 'cannot start' : 'not found'}</span>
    </span>
  )
}
