import { HANDOFF } from '@shared/branding'
import { LIGHT } from '@shared/handoff'
import type { Settings } from '@shared/settings'
import { useApp } from '../store'
import { ProgramPicker } from './ProgramPicker'
import { Field, NumberInput, Section, Select, Toggle } from './ui'

type Action = Settings['makeRoom']['action']

const ACTIONS: { id: Action; title: string; text: string }[] = [
  {
    id: 'auto', title: 'Automatically, as little as needed (recommended)',
    text: `Nothing changes while there is room. When VRAM gets short, Basalt starts again leaving more of it free (a little slower); when RAM gets short, with lighter settings (${LIGHT.maxRunning} requests at once, ${LIGHT.maxContext / 1024}k context, no images). When neither is enough, it pauses.`
  },
  { id: 'pause', title: 'Pause', text: 'The model unloads within seconds and frees its VRAM and most of its RAM; the server keeps answering. It loads again when the program closes.' },
  { id: 'stop', title: 'Stop', text: 'Basalt stops completely and starts again when the program closes.' },
  { id: 'profile', title: 'Switch to another profile', text: 'Basalt starts again with a profile you choose, and goes back when the program closes.' }
]

/** What GPU handoff is doing right now, in a few words. */
function statusText(detected: string | null, done: string | null, note: string | null): string | null {
  if (!detected) return null
  if (done === 'watching') return `${detected} needs the GPU; there is room, nothing changed`
  if (done === 'adjusted') return `${detected} needs the GPU; Basalt runs with ${note}`
  if (done === 'paused') return `${detected} needs the GPU; Basalt is paused`
  if (done === 'stopped') return `${detected} needs the GPU; Basalt is stopped`
  if (done === 'switched') return `${detected} needs the GPU; Basalt switched profile`
  return `${detected} runs`
}

/** Settings → GPU handoff: when Basalt steps aside for another program, and how. */
export function HandoffSection(): React.JSX.Element | null {
  const settings = useApp((s) => s.settings)
  const state = useApp((s) => s.makeRoom)
  if (!settings) return null
  const m = settings.makeRoom
  const set = (patch: Partial<typeof m>): Promise<unknown> => window.api.updateSettings({ makeRoom: { ...m, ...patch } })
  const status = statusText(state.detected, state.done, state.note)

  return (
    <Section label={<>{HANDOFF}{status ? <span className="accent"> · {status}</span> : null}</>}>
      <p className="lede">
        When another program needs the GPU while Basalt runs, Basalt steps aside, and goes back to normal when that program closes. Checked every 10
        seconds; starting again takes about 25 seconds.
      </p>
      <div className="form">
        <Field label="Enabled"><Toggle checked={m.enabled} onChange={(v) => set({ enabled: v })} label="Step aside for other programs" /></Field>
        <Field label="Which programs" wide>
          <div className="row wrap" style={{ marginBottom: 12 }}>
            <button className={`chip${m.trigger === 'list' ? ' on' : ''}`} onClick={() => set({ trigger: 'list' })}>Programs I choose</button>
            <button className={`chip${m.trigger === 'vram' ? ' on' : ''}`} onClick={() => set({ trigger: 'vram' })}>Any program using a lot of VRAM</button>
          </div>
          {m.trigger === 'list' ? (
            <ProgramPicker value={m.processes} onChange={(processes) => void set({ processes })} />
          ) : (
            <div className="row">
              <span className="small">Any program holding at least</span>
              <NumberInput value={Math.round((m.vramMib / 1024) * 10) / 10} min={0.5} step={0.5} onChange={(v) => set({ vramMib: Math.max(256, Math.round((v ?? 2) * 1024)) })} />
              <span className="small">GB of VRAM</span>
              <span className="muted small">· browsers and chat apps stay below 1 GB; Basalt itself and Windows are never counted</span>
            </div>
          )}
        </Field>
        <Field label="What Basalt does" wide>
          <div className="pick-list">
            {ACTIONS.map((a) => (
              <label key={a.id} className={`pick${m.action === a.id ? ' on' : ''}`}>
                <input type="radio" name="handoff-action" checked={m.action === a.id} onChange={() => set({ action: a.id })} />
                <span className="pick-body">
                  <span className="pick-name">{a.title}</span>
                  <span className="muted small">{a.text}</span>
                </span>
              </label>
            ))}
          </div>
        </Field>
        {m.action === 'profile' ? (
          <Field label="Profile to switch to">
            <Select value={m.profileId ?? ''} options={[{ value: '', label: 'Choose…' }, ...settings.profiles.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => set({ profileId: v || null })} />
          </Field>
        ) : null}
      </div>
    </Section>
  )
}
