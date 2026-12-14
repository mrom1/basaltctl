import { useEffect, useState } from 'react'
import type { AppInfo, BasaltInstall, SystemInfo } from '@shared/ipc'
import { Button, Copyable, Field, Section, Select, Toggle } from '../components/ui'
import { useApp } from '../store'

export function SettingsPage({ install, info }: { install: BasaltInstall | null; info: AppInfo }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const gaming = useApp((s) => s.gaming)
  const [system, setSystem] = useState<SystemInfo | null>(null)
  const [processText, setProcessText] = useState<string | null>(null)

  useEffect(() => {
    void window.api.systemInfo().then(setSystem)
  }, [])

  if (!settings) return <div />
  const app = settings.app
  const g = settings.gaming
  const setApp = (patch: Partial<typeof app>): Promise<unknown> => window.api.updateSettings({ app: { ...app, ...patch } })
  const setGaming = (patch: Partial<typeof g>): Promise<unknown> => window.api.updateSettings({ gaming: { ...g, ...patch } })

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
          <Toggle checked={app.closeToTray} onChange={(v) => setApp({ closeToTray: v })} label="Closing the window keeps BasaltDeck in the tray (Basalt keeps running)" />
          <Toggle checked={system?.loginItem ?? false} onChange={async (v) => setSystem(await window.api.setLoginItem(v))} label={<>Start with Windows, in the tray{system && !system.canSetLoginItem ? <span className="muted"> · only for the packaged exe</span> : null}</>} />
          <Toggle checked={app.autoStart} onChange={(v) => setApp({ autoStart: v })} label="Start the active profile when BasaltDeck starts" />
          <Toggle checked={app.watchdog} onChange={(v) => setApp({ watchdog: v })} label="Restart Basalt when it crashes (up to 3 times in 10 minutes), with a notification" />
        </div>
      </Section>

      <Section label={<>Gaming mode{gaming.detected ? <span className="accent"> · {gaming.detected} running{gaming.active ? ', Basalt adjusted' : ''}</span> : null}</>}>
        <p className="lede">When one of these programs starts while Basalt runs, BasaltDeck stops Basalt or switches it to a lighter profile, and brings your profile back when the program closes. Checked every 10 seconds.</p>
        <div className="form">
          <Field label="Enabled"><Toggle checked={g.enabled} onChange={(v) => setGaming({ enabled: v })} label="Watch for games" /></Field>
          <Field label="Programs" wide hint="One executable name per line, as in Task Manager's Details tab, e.g. Wow.exe or UnrealEditor.exe.">
            <textarea
              className="input mono"
              rows={4}
              value={processText ?? g.processes.join('\n')}
              onChange={(e) => setProcessText(e.target.value)}
              onBlur={async () => {
                if (processText === null) return
                await setGaming({ processes: processText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) })
                setProcessText(null)
              }}
            />
          </Field>
          <Field label="Then">
            <Select value={g.action} options={[{ value: 'stop', label: 'Stop Basalt (frees all its VRAM)' }, { value: 'profile', label: 'Switch to a gaming profile' }]} onChange={(v) => setGaming({ action: v })} />
          </Field>
          {g.action === 'profile' ? (
            <Field label="Gaming profile" hint="One with a large VRAM reserve and a smaller context, e.g. the starter Gaming profile.">
              <Select value={g.gamingProfileId ?? ''} options={[{ value: '', label: 'Choose…' }, ...settings.profiles.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => setGaming({ gamingProfileId: v || null })} />
            </Field>
          ) : null}
        </div>
      </Section>

      <Section label="Network access">
        <p className="lede">Profiles with "Allow other devices on the network" listen on all interfaces and require this key (Basalt refuses network access without one). It is passed to Basalt from a file, so it does not show in the process list.</p>
        {settings.lanKey ? <Copyable text={settings.lanKey} /> : <div className="muted small">No key yet; one is created when a profile turns network access on.</div>}
        <div className="row">
          <Button kind="ghost" onClick={() => window.api.regenerateLanKey()}>{settings.lanKey ? 'New key' : 'Create key'}</Button>
          {settings.lanKey ? <span className="muted small">A new key takes effect on the next start; clients need the new one.</span> : null}
        </div>
      </Section>

      <Section label="Settings file">
        <p className="lede">Everything BasaltDeck remembers is in this one file{info.portable ? ', next to the exe' : ''}. Copy the exe and this file to move BasaltDeck.</p>
        <div className="field">
          <span className="value">{info.settingsPath}</span>
          <Button kind="ghost" onClick={() => window.api.openPath(info.settingsPath.replace(/[\\/][^\\/]+$/, ''))}>Open folder</Button>
        </div>
      </Section>
    </>
  )
}
