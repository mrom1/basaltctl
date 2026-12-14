import type { BasaltInstall } from '@shared/ipc'
import mark from '../assets/basalt-mark.svg'

export type PageId = 'server' | 'profiles' | 'updates' | 'energy' | 'clients' | 'settings'

const PAGES: { id: PageId; label: string }[] = [
  { id: 'server', label: 'Server' },
  { id: 'profiles', label: 'Profiles' },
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
}

export function TitleBar({ page, onPage, install, configured }: Props): React.JSX.Element {
  return (
    <header className="titlebar">
      <div className="brand">
        <img src={mark} alt="" />
        BasaltDeck
      </div>
      <span className="sep" />
      <InstallState install={install} configured={configured} />
      <nav className="nav">
        {PAGES.map((p) => (
          <button key={p.id} aria-current={p.id === page ? 'page' : undefined} onClick={() => onPage(p.id)}>
            {p.label}
          </button>
        ))}
      </nav>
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
