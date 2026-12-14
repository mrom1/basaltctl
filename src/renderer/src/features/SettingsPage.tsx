import type { BasaltInstall } from '@shared/ipc'
import type { Settings, SettingsPatch } from '@shared/settings'

interface Props {
  settings: Settings
  install: BasaltInstall | null
  onUpdate(patch: SettingsPatch): Promise<void>
}

export function SettingsPage({ settings, install, onUpdate }: Props): React.JSX.Element {
  const browse = async (): Promise<void> => {
    const dir = await window.api.pickFolder('Select the Basalt folder (the one that holds bin\\basalt.exe)')
    if (dir) await onUpdate({ basaltDir: dir })
  }

  return (
    <>
      <section className="section">
        <h2 className="label">Basalt folder</h2>
        <p className="lede">The folder you extracted the Basalt release into. It holds bin\basalt.exe, serve and the .venv.</p>
        <div className="field">
          <span className="value">{settings.basaltDir ?? <span className="muted">not set</span>}</span>
          <button className="btn" onClick={() => void browse()}>
            {settings.basaltDir ? 'Change' : 'Choose folder'}
          </button>
        </div>
        <InstallNote install={install} />
      </section>
    </>
  )
}

function InstallNote({ install }: { install: BasaltInstall | null }): React.JSX.Element | null {
  if (!install) return null
  if (install.version) return <div className="note ok">basalt.exe {install.version}</div>
  return <div className="note err">{install.error}</div>
}
