import { useEffect, useState } from 'react'
import { HANDOFF } from '@shared/branding'
import type { AppInfo, BasaltInstall, SystemInfo } from '@shared/ipc'
import { Button, Section, Toggle } from '../components/ui'
import { DiagnosticsSection } from '../components/DiagnosticsSection'
import { HandoffSection } from '../components/HandoffSection'
import { MARK_TITLE, type SettingsTab } from '../components/TitleBar'
import { useApp, useSettingsMarks } from '../store'
import { ChecksPage } from './ChecksPage'
import { UpdatesPage } from './UpdatesPage'

const TABS: { id: SettingsTab; label: string; sub: string }[] = [
  { id: 'general', label: 'General', sub: 'Basalt folder, tray, autostart' },
  { id: 'checks', label: 'Checks', sub: 'What Basalt needs on this PC' },
  { id: 'updates', label: 'Updates', sub: 'Basalt and basaltctl versions' },
  { id: 'handoff', label: HANDOFF, sub: 'Making room for other GPU programs' },
  { id: 'network', label: 'Network', sub: 'The key other devices use' },
  { id: 'diagnostics', label: 'Diagnostics', sub: 'Logs and problem reports' }
]

/**
 * The password other devices need when a profile lets them in. Masked, and it says whether any profile
 * uses it: on this PC alone it does nothing.
 */
function NetworkKey(): React.JSX.Element | null {
  const settings = useApp((s) => s.settings)
  const [shown, setShown] = useState(false)
  if (!settings) return null
  const users = settings.profiles.filter((p) => p.lan).map((p) => p.name)
  const key = settings.lanKey
  return (
    <Section label="Network access">
      <p className="lede">
        Basalt is reachable only from this PC, unless a profile has "Allow other devices on the network" on. Then other devices (a laptop, a phone) must
        send this key as their API key, and Basalt refuses requests without it. Clients shows the address and settings to use there.
      </p>
      <div className={`note ${users.length ? 'ok' : 'muted'}`} style={{ marginTop: 0, marginBottom: 12 }}>
        {users.length ? `Used by: ${users.join(', ')}.` : 'Not used: no profile allows other devices, so nothing needs this key.'}
      </div>
      {key ? (
        <div className="row wrap">
          <span className="mono">{shown ? key : `${key.slice(0, 5)}${'•'.repeat(16)}`}</span>
          <Button kind="ghost" onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show'}</Button>
          <Button kind="ghost" onClick={() => window.api.copy(key)}>Copy</Button>
          <Button kind="ghost" title="Devices using the old key need the new one; a running profile uses it from its next start" onClick={() => window.api.regenerateLanKey()}>New key</Button>
        </div>
      ) : (
        <div className="row">
          <span className="muted small">No key yet; one is created when a profile turns network access on.</span>
          <Button kind="ghost" onClick={() => window.api.regenerateLanKey()}>Create key</Button>
        </div>
      )}
    </Section>
  )
}

interface Props {
  tab: SettingsTab
  onTab(tab: SettingsTab): void
  install: BasaltInstall | null
  info: AppInfo
  onReport(): void
  /** After an update or a rollback: the installed version is read again. */
  onInstalled(): void
}

/** Settings, with the maintenance pages (Checks, Updates) beside them: a side menu, one part at a time. */
export function SettingsPage({ tab, onTab, install, info, onReport, onInstalled }: Props): React.JSX.Element {
  const marks = useSettingsMarks(install?.version ?? null)
  const mark = (id: SettingsTab): 'fail' | 'warn' | 'update' | null => (id === 'checks' ? marks.checks : id === 'updates' && marks.updates ? 'update' : null)
  return (
    <div className="split">
      <aside className="list">
        {TABS.map((t) => {
          const m = mark(t.id)
          return (
            <button key={t.id} className={`list-item${t.id === tab ? ' current' : ''}`} aria-current={t.id === tab ? 'page' : undefined} onClick={() => onTab(t.id)}>
              <span className="list-title">
                {t.label}
                {m ? <span className={`nav-badge ${m}`} title={MARK_TITLE[m]} aria-label={MARK_TITLE[m]} /> : null}
              </span>
              <span className="list-sub">{t.sub}</span>
            </button>
          )
        })}
      </aside>
      <div className="detail">
        {tab === 'general' ? <General install={install} info={info} /> : null}
        {tab === 'checks' ? <ChecksPage /> : null}
        {tab === 'updates' ? <UpdatesPage onInstalled={onInstalled} /> : null}
        {tab === 'handoff' ? <HandoffSection /> : null}
        {tab === 'network' ? <NetworkKey /> : null}
        {tab === 'diagnostics' ? <DiagnosticsSection onReport={onReport} /> : null}
      </div>
    </div>
  )
}

function General({ install, info }: Pick<Props, 'install' | 'info'>): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [system, setSystem] = useState<SystemInfo | null>(null)

  useEffect(() => {
    void window.api.systemInfo().then(setSystem)
  }, [])

  if (!settings) return <div />
  const app = settings.app
  const setApp = (patch: Partial<typeof app>): Promise<unknown> => window.api.updateSettings({ app: { ...app, ...patch } })

  const browse = async (): Promise<void> => {
    const dir = await window.api.pickFolder('Select the Basalt folder (the one that holds bin\\basalt.exe)')
    if (dir) await window.api.updateSettings({ basaltDir: dir })
  }

  return (
    <>
      <Section label="Basalt folder">
        <p className="lede">The folder you extracted the Basalt release into. It holds bin\basalt.exe, serve and the .venv.</p>
        <div className="field">
          <span className="value">{settings.basaltDir ?? <span className="muted">not set</span>}</span>
          <Button onClick={browse}>{settings.basaltDir ? 'Change' : 'Choose folder'}</Button>
        </div>
        {install ? <div className={`note ${install.version ? 'ok' : 'err'}`}>{install.version ? `basalt.exe ${install.version}` : install.error}</div> : null}
      </Section>

      <Section label="Behaviour">
        <div className="stack">
          <Toggle checked={app.closeToTray} onChange={(v) => setApp({ closeToTray: v })} label="Closing the window keeps basaltctl in the tray (Basalt keeps running)" />
          <Toggle checked={system?.loginItem ?? false} onChange={async (v) => setSystem(await window.api.setLoginItem(v))} label={<>Start with Windows, in the tray{system && !system.canSetLoginItem ? <span className="muted"> · only for the packaged exe</span> : null}</>} />
          <Toggle checked={app.autoStart} onChange={(v) => setApp({ autoStart: v })} label="Start the active profile when basaltctl starts" />
          <Toggle checked={app.watchdog} onChange={(v) => setApp({ watchdog: v })} label="Restart Basalt when it crashes (up to 3 times in 10 minutes), with a notification" />
          <Toggle checked={app.checkAppUpdates} onChange={(v) => setApp({ checkAppUpdates: v })} label="Look for new basaltctl versions on GitHub when it starts (Settings and Updates show a dot)" />
          <Toggle checked={app.previewUpdates} onChange={(v) => setApp({ previewUpdates: v })} label={<>Include preview versions <span className="muted">· for testers: newer, less tested; the final version follows by itself</span></>} />
        </div>
      </Section>

      <Section label="Settings file">
        <p className="lede">
          Everything basaltctl remembers is in this one file.{' '}
          {info.portable
            ? 'It sits next to the exe (portable mode): copy both to move basaltctl to another PC or a USB drive.'
            : 'For portable mode, move it next to basaltctl.exe: a settings file there is always used first.'}
        </p>
        <div className="field">
          <span className="value">{info.settingsPath}</span>
          <Button kind="ghost" onClick={() => window.api.openPath(info.settingsPath.replace(/[\\/][^\\/]+$/, ''))}>Open folder</Button>
        </div>
      </Section>
    </>
  )
}
