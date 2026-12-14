import { useEffect, useMemo, useState } from 'react'
import type { PackInfo } from '@shared/ipc'
import { KV_FORMATS, PLE_IO, VISION_MODES, type Profile } from '@shared/settings'
import { Button, Copyable, errorText, Field, formatBytes, NumberInput, Progress, Section, Select, TextInput, Toggle } from '../components/ui'
import { clearTask, useApp, useTaskLines } from '../store'

const KV_LABELS: Record<(typeof KV_FORMATS)[number], string> = {
  fp16: 'fp16 (default, most memory)',
  int8: 'int8 (recommended)',
  nvfp4: 'nvfp4 (half of int8, slightly lower quality)',
  q4_0: 'q4_0 (experimental)',
  k8v4: 'k8v4 (experimental)',
  k8v5: 'k8v5 (experimental)'
}

function newProfile(model: string): Profile {
  const alias = (model.split(/[\\/]/).pop() ?? 'model').replace(/\.basalt$/i, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'model'
  return {
    id: crypto.randomUUID(), name: 'New profile', model, alias, gpu: 0, kv: 'int8', maxContext: 262_144, maxRunning: 4,
    vramReserveMib: null, conversationCacheMib: null, pleIo: 'direct', vision: 'off', idleUnloadS: null, port: 8090, lan: false, extra: {}
  }
}

export function ProfilesPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const server = useApp((s) => s.server)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [edit, setEdit] = useState<Profile | null>(null)
  /** A profile being created (New, Duplicate); not in settings until saved. */
  const [created, setCreated] = useState<Profile | null>(null)
  const [packs, setPacks] = useState<PackInfo[]>([])
  const [message, setMessage] = useState<{ text: string; err?: boolean } | null>(null)

  const profiles = settings?.profiles ?? []
  const selected = profiles.find((p) => p.id === selectedId) ?? null
  // Settings arrive as a new object on every change (the energy meter saves once a minute), so
  // the editor resets only when this profile's saved content changes.
  const selectedJson = selected ? JSON.stringify(selected) : null

  useEffect(() => {
    void window.api.scanModels().then(setPacks)
  }, [settings?.basaltDir, profiles.length])

  useEffect(() => {
    if (!selectedId && !created && profiles[0]) setSelectedId(profiles[0].id)
  }, [profiles, selectedId, created])

  useEffect(() => {
    setEdit(selectedJson ? (JSON.parse(selectedJson) as Profile) : null)
  }, [selectedJson])

  const draft = created ?? edit
  const setDraft = (p: Profile): void => (created ? setCreated(p) : setEdit(p))
  const select = (id: string | null): void => {
    setCreated(null)
    setSelectedId(id)
  }

  const dirty = useMemo(() => JSON.stringify(draft) !== selectedJson, [draft, selectedJson])

  const flash = (text: string, err = false): void => {
    setMessage({ text, err })
    setTimeout(() => setMessage(null), 5000)
  }

  const importConfig = async (): Promise<void> => {
    const path = await window.api.pickFile('Import a Basalt config (version 2)', ['json'])
    if (!path) return
    const r = await window.api.importConfig(path)
    if (r.error) flash(r.error, true)
    else flash(`Imported ${r.imported} profile${r.imported === 1 ? '' : 's'}.`)
    const last = r.settings.profiles.at(-1)
    if (last && !r.error) select(last.id)
  }

  const addStarters = async (model: string): Promise<void> => {
    const s = await window.api.addStarterProfiles(model)
    const first = s.profiles.at(-2)
    if (first) select(first.id)
    flash('Added "Full speed" and "Shared GPU" profiles for this model.')
  }

  if (!settings) return <div />

  return (
    <div className="split">
      <aside className="list">
        <div className="list-actions">
          <Button onClick={() => setCreated(newProfile(packs[0]?.path ?? ''))}>New</Button>
          <Button kind="ghost" onClick={importConfig}>Import config</Button>
        </div>
        {created ? (
          <div className="list-item current">
            <span className="list-title">{created.name}<span className="tag">unsaved</span></span>
          </div>
        ) : null}
        {profiles.map((p) => (
          <button key={p.id} className={`list-item${!created && p.id === selectedId ? ' current' : ''}`} onClick={() => select(p.id)}>
            <span className="list-title">
              {server?.profileId === p.id && server.status === 'ready' ? <span className="dot ready" /> : null}
              {p.name}
              {settings.activeProfileId === p.id ? <span className="tag">active</span> : null}
            </span>
            <span className="list-sub mono">{p.alias} · {p.kv} · {Math.round(p.maxContext / 1024)}k · {p.maxRunning} slot{p.maxRunning > 1 ? 's' : ''} · :{p.port}</span>
          </button>
        ))}
        {!profiles.length ? (
          <div className="empty small">
            No profiles yet.
            {packs.length ? (
              <div className="stack">
                {packs.map((pk) => (
                  <Button key={pk.path} kind="ghost" onClick={() => addStarters(pk.path)}>Starter profiles for {pk.name}</Button>
                ))}
              </div>
            ) : (
              <p>Set the Basalt folder in Settings so BasaltDeck can find your .basalt files.</p>
            )}
          </div>
        ) : null}
      </aside>

      <div className="detail">
        {message ? <div className={`banner${message.err ? ' err' : ''}`}>{message.text}</div> : null}
        {draft ? (
          <Editor
            key={draft.id}
            draft={draft}
            setDraft={setDraft}
            dirty={dirty}
            isNew={created !== null}
            packs={packs}
            onSaved={(id) => {
              select(id)
              flash('Saved. A running server picks changes up on its next start.')
            }}
            onDeleted={() => select(null)}
            onDuplicate={(copy) => setCreated(copy)}
            onStarters={async (model) => {
              setCreated(null)
              await addStarters(model)
            }}
          />
        ) : (
          <div className="empty">Pick a profile, or create one.</div>
        )}
      </div>
    </div>
  )
}

interface EditorProps {
  draft: Profile
  setDraft: (p: Profile) => void
  dirty: boolean
  isNew: boolean
  packs: PackInfo[]
  onSaved: (id: string) => void
  onDeleted: () => void
  onDuplicate: (copy: Profile) => void
  onStarters: (model: string) => Promise<void>
}

function Editor({ draft, setDraft, dirty, isNew, packs, onSaved, onDeleted, onDuplicate, onStarters }: EditorProps): React.JSX.Element {
  const server = useApp((s) => s.server)
  const settings = useApp((s) => s.settings)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [extraText, setExtraText] = useState(() => JSON.stringify(draft.extra, null, 2))
  const set = <K extends keyof Profile>(key: K, value: Profile[K]): void => setDraft({ ...draft, [key]: value })

  useEffect(() => {
    void window.api.configPreview(draft).then(setPreview)
  }, [draft])

  const running = server?.profileId === draft.id && (server.status === 'ready' || server.status === 'starting')
  const pack = packs.find((p) => p.path.toLowerCase() === draft.model.toLowerCase())

  const save = async (): Promise<void> => {
    setError(null)
    try {
      await window.api.saveProfile(draft)
      onSaved(draft.id)
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <>
      <Section
        label={isNew ? 'New profile' : 'Profile'}
        aside={
          <div className="row">
            {!isNew ? <Button kind="ghost" onClick={() => onDuplicate({ ...structuredClone(draft), id: crypto.randomUUID(), name: `${draft.name} (copy)` })}>Duplicate</Button> : null}
            {!isNew ? (
              <Button kind="danger" disabled={running} title={running ? 'Stop the server first' : undefined} onClick={async () => {
                await window.api.deleteProfile(draft.id)
                onDeleted()
              }}>Delete</Button>
            ) : null}
            <Button onClick={save} disabled={!dirty && !isNew}>{isNew ? 'Create' : 'Save'}</Button>
            {!isNew && !dirty ? <Button kind="ghost" onClick={() => window.api.serverStart(draft.id)}>{running ? 'Restart with it' : 'Start'}</Button> : null}
          </div>
        }
      >
        {error ? <div className="banner err">{error}</div> : null}
        <div className="form">
          <Field label="Name"><TextInput value={draft.name} onChange={(v) => set('name', v)} /></Field>
          <Field label="Model file" wide hint={pack ? `${formatBytes(pack.sizeBytes)}${pack.usedBy.length ? ` · used by ${pack.usedBy.join(', ')}` : ''}` : draft.model ? 'File not found in the scanned folders.' : undefined}>
            <span className="row">
              <Select
                value={draft.model}
                options={[...(pack || !draft.model ? [] : [{ value: draft.model, label: draft.model }]), ...packs.map((p) => ({ value: p.path, label: p.name })), ...(draft.model ? [] : [{ value: '', label: 'Choose a .basalt file' }])]}
                onChange={(v) => set('model', v)}
              />
              <Button kind="ghost" onClick={async () => {
                const path = await window.api.pickFile('Select a .basalt model file', ['basalt'])
                if (path) set('model', path)
              }}>Browse</Button>
              {draft.model && isNew ? <Button kind="ghost" onClick={() => onStarters(draft.model)}>Use starter profiles instead</Button> : null}
            </span>
          </Field>
          <Field label="Model name (API)" hint="What clients send as model."><TextInput mono value={draft.alias} onChange={(v) => set('alias', v)} /></Field>
          <Field label="Port"><NumberInput value={draft.port} min={1} max={65535} onChange={(v) => set('port', v ?? 8090)} /></Field>
          <Field label="Context" hint={`${Math.round(draft.maxContext / 1024)}k tokens. Every slot can reach it; memory grows as conversations do. Qwen4-35B-A3B goes to 1,048,576.`}>
            <span className="row">
              <NumberInput value={draft.maxContext} min={1024} max={1_048_576} step={1024} onChange={(v) => set('maxContext', v ?? 8192)} />
              {[131_072, 262_144, 524_288, 1_048_576].map((n) => (
                <button key={n} className={`chip${draft.maxContext === n ? ' on' : ''}`} onClick={(e) => {
                  e.preventDefault()
                  set('maxContext', n)
                }}>{n / 1024}k</button>
              ))}
            </span>
          </Field>
          <Field label="KV cache"><Select value={draft.kv} options={KV_FORMATS.map((k) => ({ value: k, label: KV_LABELS[k] }))} onChange={(v) => set('kv', v)} /></Field>
          <Field label="Parallel requests" hint="Slots. 8 gave ~1,200 tok/s combined on an RTX 5090; a lone request runs 5-10% slower than with 1."><NumberInput value={draft.maxRunning} min={1} max={64} onChange={(v) => set('maxRunning', v ?? 1)} /></Field>
          <Field label="VRAM reserve (MiB)" hint="Kept free for other programs (games, Unreal). Empty: the model's own small default."><NumberInput nullable placeholder="default" value={draft.vramReserveMib} min={0} step={512} onChange={(v) => set('vramReserveMib', v)} /></Field>
          <Field label="Conversation cache (MiB)" hint="RAM that keeps idle conversations, so returning agents don't re-read their prompt. Empty: off."><NumberInput nullable placeholder="off" value={draft.conversationCacheMib} min={0} step={1024} onChange={(v) => set('conversationCacheMib', v)} /></Field>
          <Field label="N-gram table" hint="RAM is ~5% faster and makes cold prompt reads steady, but locks the whole table in RAM (20.3 GiB for the Unbound Q8_0 pack).">
            <Select value={draft.pleIo} options={PLE_IO.map((v) => ({ value: v, label: v === 'direct' ? 'Read from SSD (direct)' : 'Locked in RAM' }))} onChange={(v) => set('pleIo', v)} />
          </Field>
          <Field label="Images"><Select value={draft.vision} options={VISION_MODES.map((v) => ({ value: v, label: v === 'off' ? 'Off' : v === 'dynamic' ? 'On (dynamic, no VRAM between images)' : 'On (CPU, slow)' }))} onChange={(v) => set('vision', v)} /></Field>
          <Field label="Unload when idle (s)" hint="Frees all VRAM after this long without requests; the next request loads it again. Empty: never."><NumberInput nullable placeholder="never" value={draft.idleUnloadS} min={1} step={60} onChange={(v) => set('idleUnloadS', v)} /></Field>
          <Field label="GPU"><NumberInput value={draft.gpu} min={0} onChange={(v) => set('gpu', v ?? 0)} /></Field>
          <Field label="Network" hint={draft.lan ? `Listens on all interfaces; clients need the API key${settings?.lanKey ? '' : ' (created on save)'}. See Clients.` : 'Only this PC can connect.'}>
            <Toggle checked={draft.lan} onChange={(v) => set('lan', v)} label="Allow other devices on the network" />
          </Field>
          <Field label="Extra engine flags" wide hint='Any other Basalt setting for the model entry, by its config name, e.g. {"spec": 0, "drafter": "mtp"}.'>
            <textarea
              className="input mono"
              rows={3}
              value={extraText}
              spellCheck={false}
              onChange={(e) => {
                setExtraText(e.target.value)
                try {
                  const v = JSON.parse(e.target.value || '{}') as unknown
                  if (v && typeof v === 'object' && !Array.isArray(v)) set('extra', v as Profile['extra'])
                } catch {
                  // keep typing
                }
              }}
            />
          </Field>
        </div>
      </Section>

      <Section label="Basalt config this writes">
        <Copyable text={preview} />
      </Section>

      {!isNew ? <BenchmarkSection profile={draft} /> : null}
    </>
  )
}

function BenchmarkSection({ profile }: { profile: Profile }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const task = useApp((s) => s.tasks['bench'])
  const lines = useTaskLines('bench')
  const server = useApp((s) => s.server)
  const [error, setError] = useState<string | null>(null)
  const history = (settings?.benchmarks ?? []).filter((b) => b.profileId === profile.id).slice(0, 10)
  const running = task && !task.done
  const cols = ['pp16384', 'tg conv', 'tg struct', 'tg prose']

  return (
    <Section
      label="Benchmark"
      aside={
        running ? <Button kind="ghost" onClick={() => window.api.cancelBenchmark()}>Cancel</Button> : (
          <Button onClick={async () => {
            setError(null)
            clearTask('bench')
            try {
              await window.api.runBenchmark(profile.id)
            } catch (e) {
              setError(errorText(e))
            }
          }}>Run benchmark</Button>
        )
      }
    >
      <p className="lede">
        basalt-bench with this profile's settings: a 16K-token prompt read and three decode tests, once each (a few minutes).
        {server?.status === 'ready' || server?.status === 'starting' ? ' The running server is stopped for it and started again afterwards.' : ''}
      </p>
      {error ? <div className="banner err">{error}</div> : null}
      {task && task.task === 'bench' && !task.done ? (
        <>
          <Progress task={task} />
          <pre className="code tail">{lines.slice(-8).join('\n')}</pre>
        </>
      ) : null}
      {history.length ? (
        <table className="table">
          <thead>
            <tr><th>When</th><th>Basalt</th>{cols.map((c) => <th key={c} className="num">{c.replace('tg ', '')}</th>)}</tr>
          </thead>
          <tbody>
            {history.map((b) => (
              <tr key={b.id}>
                <td className="mono">{new Date(b.at).toLocaleString()}</td>
                <td className="mono muted">{b.basaltVersion ?? '?'}</td>
                {cols.map((c) => <td key={c} className="num mono">{b.rates[c] !== undefined ? Math.round(b.rates[c]).toLocaleString('en-US') : '–'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted small">No benchmark of this profile yet. Rates are tokens per second.</div>}
    </Section>
  )
}
