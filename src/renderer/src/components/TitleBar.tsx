import { useEffect, useState } from 'react'
import type { BasaltInstall } from '@shared/ipc'
import mark from '../assets/basalt-mark.svg'
import { STATUS_TEXT } from '../features/ServerPage'
import { useApp } from '../store'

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
  const diag = useApp((s) => s.diag)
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
      <InstallState install={install} configured={configured} />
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
          <button key={p.id} aria-current={p.id === page ? 'page' : undefined} onClick={() => onPage(p.id)} title={p.id === 'updates' && appUpdate?.newer ? `basaltctl ${appUpdate.latest?.version} is available` : undefined}>
            {p.label}
            {p.id === 'updates' && appUpdate?.newer ? <span className="nav-badge" aria-label="update available" /> : null}
          </button>
        ))}
      </nav>
      <div className="help">
        <button className={`help-btn${help || page === 'guide' ? ' on' : ''}`} aria-label="Help" title="Help" onClick={() => setHelp(!help)}>?</button>
        {help ? (
          <div className="help-menu" role="menu">
            <button role="menuitem" onClick={() => pick(onTour)}>Show me around<span className="muted">a short tour of the pages</span></button>
            <button role="menuitem" onClick={() => pick(() => onPage('guide'))}>Guide<span className="muted">how everything works</span></button>
            <button role="menuitem" onClick={() => pick(onSetup)}>Run setup again<span className="muted">find or install Basalt, requirements, model</span></button>
            <button role="menuitem" onClick={() => pick(onReport)}>Report a problem<span className="muted">collect what happened, see it, then send or save it</span></button>
          </div>
        ) : null}
      </div>
    </header>
  )
}

function InstallState({ install, configured }: Pick<Props, 'install' | 'configured'>): React.JSX.Element {
  if (!configured) return <span className="install"><span className="state">No Basalt folder set</span></span>
  if (!install) return <span className="install"><span className="state">Checking…</span></span>
  if (install.version) {
    return (
      <span className="install">
        Basalt <span className="state ok">· {install.version}</span>
      </span>
    )
  }
  return (
    <span className="install">
      Basalt <span className="state err">· {install.found ? 'cannot start' : 'not found'}</span>
    </span>
  )
}
