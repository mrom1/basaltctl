import { useEffect, useMemo, useState } from 'react'
import type { ModelDefaults, PackInfo, ReasoningInfo } from '@shared/ipc'
import { KV_FORMATS, NO_SAMPLING, REASONING_EFFORTS, VISION_MODES, type Measured, type Profile, type Sampling } from '@shared/settings'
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

/** "Qwen4-35B-A3B-NVFP4-PLE-Q8_0" from a pack's path. */
const modelLabel = (path: string): string => (path.split(/[\\/]/).pop() ?? path).replace(/\.basalt$/i, '') || 'no model chosen'
const gb = (mib: number): string => `${Math.round((mib / 1024) * 10) / 10} GB`

function newProfile(model: string): Profile {
  const alias = (model.split(/[\\/]/).pop() ?? 'model').replace(/\.basalt$/i, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'model'
  return {
    id: crypto.randomUUID(), name: 'New profile', model, alias, gpu: 0, kv: 'int8', maxContext: 262_144, maxRunning: 4,
    vramReserveMib: null, conversationCacheMib: null, pleIo: 'direct', vision: 'off', idleUnloadS: null, port: 8090, lan: false,
    sampling: { ...NO_SAMPLING }, reasoningEffort: null, reasoningBudgetTokens: null, extra: {}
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
            <span className="list-sub">{modelLabel(p.model)}</span>
            <span className="list-sub">{Math.round(p.maxContext / 1024)}k context · {p.maxRunning} at once{p.vramReserveMib ? ` · ${gb(p.vramReserveMib)} left free` : ''}</span>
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
              <p>Set the Basalt folder in Settings so basaltctl can find your .basalt files.</p>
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

  const measured = settings?.measured[draft.id] ?? null
  // The figures were measured with the saved settings, not with the changes being made.
  const saved = settings?.profiles.find((p) => p.id === draft.id) ?? null
  const reserveChoices = [null, 4096, 8192, 12_288]

  return (
    <>
      <div className="profile-head">
        <div className="profile-head-main">
          <input className="profile-name" value={draft.name} onChange={(e) => set('name', e.target.value)} aria-label="Profile name" spellCheck={false} />
          <div className="row wrap">
            <Select
              value={draft.model}
              options={[...(pack || !draft.model ? [] : [{ value: draft.model, label: modelLabel(draft.model) }]), ...packs.map((p) => ({ value: p.path, label: p.name })), ...(draft.model ? [] : [{ value: '', label: 'Choose a model' }])]}
              onChange={(v) => set('model', v)}
            />
            <Button kind="ghost" onClick={async () => {
              const path = await window.api.pickFile('Select a .basalt model file', ['basalt'])
              if (path) set('model', path)
            }}>Browse</Button>
            <span className="muted small">{pack ? formatBytes(pack.sizeBytes) : draft.model ? 'file not found in the scanned folders' : ''}</span>
            {draft.model && isNew ? <button className="link small" onClick={() => onStarters(draft.model)}>or add the two starter profiles for it</button> : null}
          </div>
        </div>
        <div className="row">
          {!isNew && !dirty ? <Button onClick={() => window.api.serverStart(draft.id)}>{running ? 'Restart with it' : 'Start'}</Button> : null}
          {isNew || dirty ? <Button onClick={save}>{isNew ? 'Create' : 'Save changes'}</Button> : null}
          {!isNew ? <Button kind="ghost" onClick={() => onDuplicate({ ...structuredClone(draft), id: crypto.randomUUID(), name: `${draft.name} (copy)` })}>Duplicate</Button> : null}
          {!isNew ? (
            <Button kind="ghost" disabled={running} title={running ? 'Stop the server first' : 'Delete this profile (the model file stays)'} onClick={async () => {
              await window.api.deleteProfile(draft.id)
              onDeleted()
            }}>Delete</Button>
          ) : null}
        </div>
      </div>
      {error ? <div className="banner err">{error}</div> : null}
      {dirty && !isNew ? <div className="note warn" style={{ marginTop: 0, marginBottom: 16 }}>Unsaved changes.{running ? ' The running server uses them from its next start.' : ''}</div> : null}

      <Section label="What it is for">
        <Choice
          label="How long conversations can get"
          hint={`${Math.round(draft.maxContext / 1024)}k tokens, about ${Math.round(draft.maxContext / 650).toLocaleString('en-US')} pages of text. Agents with big projects need more; memory grows only as conversations do.`}
          options={[32_768, 131_072, 262_144, 524_288, 1_048_576]}
          format={(n) => (n >= 1_048_576 ? '1M' : `${Math.round(n / 1024)}k`)}
          value={draft.maxContext}
          onPick={(v) => set('maxContext', v)}
        />
        <Choice
          label="Requests at once"
          hint={draft.maxRunning === 1 ? 'One request at a time; others wait. Fastest for a single chat.' : `Up to ${draft.maxRunning} requests run together, e.g. several agents. Together they get more done; each alone is a little slower.`}
          options={[1, 2, 4, 8]}
          format={String}
          value={draft.maxRunning}
          onPick={(v) => set('maxRunning', v)}
        />
        <Choice
          label="VRAM left for other programs"
          hint={draft.vramReserveMib ? `${gb(draft.vramReserveMib)} stays free for other programs on the GPU. Up to about 8 GB costs little speed; parts of the model then run from RAM.` : 'Basalt uses nearly all VRAM: fastest. GPU handoff can still make room when another program needs it.'}
          options={reserveChoices}
          format={(v) => (v === null ? 'None' : gb(v))}
          value={draft.vramReserveMib}
          onPick={(v) => set('vramReserveMib', v)}
        />
        <Choice
          label="N-gram table"
          hint={draft.pleIo === 'none'
            ? 'Disabled: use this for models without an n-gram table.'
            : draft.pleIo === 'ram'
            ? `Locked in RAM: about 5% faster, and prompts read evenly even when they are new. It takes its full size in RAM for as long as Basalt runs (about 20 GB for the Qwen4-35B-A3B Q8 pack).${ngramRamNote(measured, saved?.pleIo ?? draft.pleIo)}`
            : 'Read from the SSD as needed: almost as fast, and the RAM stays free. Needs a fast NVMe SSD; models without an n-gram table ignore this.'}
          options={['none', 'direct', 'ram'] as Profile['pleIo'][]}
          format={(v) => (v === 'none' ? 'None' : v === 'ram' ? 'In RAM' : 'On the SSD')}
          value={draft.pleIo}
          onPick={(v) => set('pleIo', v)}
        />
        <div className="choice">
          <span className="choice-label">Also</span>
          <div className="stack">
            <Toggle checked={draft.vision !== 'off'} onChange={(v) => set('vision', v ? 'dynamic' : 'off')} label="Images and video as input (uses about 1 GB of RAM more)" />
            <Toggle checked={draft.lan} onChange={(v) => set('lan', v)} label={<>Other devices on the network can use it <span className="muted">(they need the API key from Settings{settings?.lanKey ? '' : ', made on saving'})</span></>} />
          </div>
        </div>
      </Section>

      {!isNew ? <OnThisPc measured={measured} running={running} ngramInRam={saved?.pleIo === 'ram'} /> : null}

      <SamplingSection draft={draft} setDraft={setDraft} />

      <details className="advanced">
        <summary>Advanced</summary>
        <div className="form" style={{ marginTop: 18 }}>
          <Field label="Model name for clients" hint="What clients send as model."><TextInput mono value={draft.alias} onChange={(v) => set('alias', v)} /></Field>
          <Field label="Port"><NumberInput value={draft.port} min={1} max={65535} onChange={(v) => set('port', v ?? 8090)} /></Field>
          <Field label="Context (tokens)"><NumberInput value={draft.maxContext} min={1024} max={1_048_576} step={1024} onChange={(v) => set('maxContext', v ?? 8192)} /></Field>
          <Field label="Requests at once"><NumberInput value={draft.maxRunning} min={1} max={64} onChange={(v) => set('maxRunning', v ?? 1)} /></Field>
          <Field label="VRAM left free (MiB)" hint="Empty: the model's own small default."><NumberInput nullable placeholder="default" value={draft.vramReserveMib} min={0} step={512} onChange={(v) => set('vramReserveMib', v)} /></Field>
          <Field label="KV cache format"><Select value={draft.kv} options={KV_FORMATS.map((k) => ({ value: k, label: KV_LABELS[k] }))} onChange={(v) => set('kv', v)} /></Field>
          <Field label="Conversation cache (MiB)" hint="RAM that keeps idle conversations, so returning agents don't re-read their prompt. Grows with use up to this size. Empty: off."><NumberInput nullable placeholder="off" value={draft.conversationCacheMib} min={0} step={1024} onChange={(v) => set('conversationCacheMib', v)} /></Field>
          <Field label="Images"><Select value={draft.vision} options={VISION_MODES.map((v) => ({ value: v, label: v === 'off' ? 'Off' : v === 'dynamic' ? 'On (dynamic, no VRAM between images)' : 'On (CPU, slow)' }))} onChange={(v) => set('vision', v)} /></Field>
          <Field label="Unload when idle (s)" hint="Frees all VRAM after this long without requests; the next request loads it again. Empty: never."><NumberInput nullable placeholder="never" value={draft.idleUnloadS} min={1} step={60} onChange={(v) => set('idleUnloadS', v)} /></Field>
          <Field label="GPU"><NumberInput value={draft.gpu} min={0} onChange={(v) => set('gpu', v ?? 0)} /></Field>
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
        <div className="label" style={{ margin: '24px 0 12px' }}>Basalt config this writes</div>
        <Copyable text={preview} />
      </details>

      {!isNew ? <BenchmarkSection profile={draft} /> : null}
    </>
  )
}

const EFFORT_LABELS: Record<string, string> = { none: 'Off (no thinking)', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }

/**
 * Sampling and thinking defaults: what a request gets for a field it leaves out. Empty fields show the model
 * file's own value; the effort levels come from the running Basalt, which reads them from the chat template.
 */
function SamplingSection({ draft, setDraft }: { draft: Profile; setDraft: (p: Profile) => void }): React.JSX.Element {
  const server = useApp((s) => s.server)
  const set = <K extends keyof Profile>(key: K, value: Profile[K]): void => setDraft({ ...draft, [key]: value })
  const [defaults, setDefaults] = useState<ModelDefaults | null>(null)
  const [reasoning, setReasoning] = useState<ReasoningInfo | null>(null)

  useEffect(() => {
    let current = true
    setDefaults(null)
    if (draft.model) void window.api.modelDefaults(draft.model).then((d) => current && setDefaults(d))
    return () => {
      current = false
    }
  }, [draft.model])
  useEffect(() => {
    let current = true
    void window.api.profileReasoning(draft.id).then((r) => current && setReasoning(r))
    return () => {
      current = false
    }
  }, [draft.id, server?.status, server?.profileId, server?.port])

  const s = draft.sampling
  const setS = <K extends keyof Sampling>(key: K, value: Sampling[K]): void => set('sampling', { ...s, [key]: value })
  const model = defaults?.sampling ?? {}
  // The model's value as the empty field's placeholder; without one, what Basalt does then.
  const ph = (field: string, otherwise: string): string => (model[field] !== undefined ? `${model[field]} (model)` : otherwise)
  const changed = [...Object.values(s).filter((v) => v !== null), draft.reasoningEffort, draft.reasoningBudgetTokens || null].filter((v) => v !== null).length

  // Only the levels this model has, once a running Basalt has said; until then all of Basalt's, and the saved one.
  const levels = reasoning ? reasoning.supported : [...REASONING_EFFORTS].reverse()
  const effortOptions = [
    { value: '', label: `Model's default${reasoning?.default ? ` (${EFFORT_LABELS[reasoning.default] ?? reasoning.default})` : ''}` },
    ...[...new Set([...levels, ...(draft.reasoningEffort ? [draft.reasoningEffort] : [])])].map((l) => ({ value: l, label: EFFORT_LABELS[l] ?? l }))
  ]

  return (
    <details className="advanced">
      <summary>Sampling and thinking{changed ? <span className="accent"> · {changed} set</span> : <span className="muted"> · the model's defaults</span>}</summary>
      <p className="lede" style={{ marginTop: 14 }}>
        Defaults for requests that do not send their own: a client's values always win, and agent tools often send their own temperature. Empty
        fields keep the model's values, which come with the model file{model.temperature !== undefined ? `: ${modelSamplingText(model)}` : ''}.
      </p>
      {defaults?.error ? <div className="note warn" style={{ marginTop: 0, marginBottom: 12 }}>{defaults.error}</div> : null}
      <div className="form">
        <Field label="Temperature" hint="Higher is more varied, 0 always picks the likeliest token."><NumberInput nullable placeholder={ph('temperature', 'Basalt default')} value={s.temperature} min={0} step={0.05} onChange={(v) => setS('temperature', v)} /></Field>
        <Field label="Top-p"><NumberInput nullable placeholder={ph('top_p', 'off')} value={s.topP} min={0.01} max={1} step={0.01} onChange={(v) => setS('topP', v)} /></Field>
        <Field label="Top-k" hint="0 or -1: off."><NumberInput nullable placeholder={ph('top_k', 'off')} value={s.topK} min={-1} step={1} onChange={(v) => setS('topK', v)} /></Field>
        <Field label="Min-p"><NumberInput nullable placeholder={ph('min_p', 'off')} value={s.minP} min={0} max={1} step={0.01} onChange={(v) => setS('minP', v)} /></Field>
        <Field label="Repetition penalty" hint="1: off. Applies to the last 64 tokens."><NumberInput nullable placeholder={ph('repetition_penalty', 'off')} value={s.repetitionPenalty} min={0.01} step={0.01} onChange={(v) => setS('repetitionPenalty', v)} /></Field>
        <Field label="Thinking temperature" hint="For the thinking part of a reply; the temperature above applies to the answer."><NumberInput nullable placeholder="same as temperature" value={s.thinkingTemperature} min={0} step={0.05} onChange={(v) => setS('thinkingTemperature', v)} /></Field>
        <Field
          label="Reasoning effort"
          hint={reasoning
            ? 'The levels this model has, as Basalt reads them from its chat template. Off turns thinking off unless a request asks for it.'
            : "Which levels a model has comes from its chat template; start the profile to see them. Levels the template does not tell apart run the same (on Qwen4, medium runs as high). Off turns thinking off unless a request asks for it."}
        >
          <Select value={draft.reasoningEffort ?? ''} options={effortOptions} onChange={(v) => set('reasoningEffort', (v || null) as Profile['reasoningEffort'])} />
        </Field>
        <Field label="Thinking budget (tokens)" hint="Thinking stops after this many tokens and the model answers. Empty: no budget."><NumberInput nullable placeholder="no budget" value={draft.reasoningBudgetTokens} min={0} step={1024} onChange={(v) => set('reasoningBudgetTokens', v || null)} /></Field>
      </div>
      {changed ? <button className="link small" style={{ marginTop: 12 }} onClick={() => setDraft({ ...draft, sampling: { ...NO_SAMPLING }, reasoningEffort: null, reasoningBudgetTokens: null })}>Back to the model's defaults</button> : null}
    </details>
  )
}

/** "temperature 1, top-p 0.95, top-k 20" from a model file's defaults. */
function modelSamplingText(model: Record<string, number>): string {
  const names: [string, string][] = [['temperature', 'temperature'], ['top_p', 'top-p'], ['top_k', 'top-k'], ['min_p', 'min-p'], ['repetition_penalty', 'repetition penalty']]
  return names.filter(([k]) => model[k] !== undefined).map(([k, n]) => `${n} ${model[k]}`).join(', ')
}

/** The n-gram table in RAM, measured with it on the SSD: whether the PC would run short. */
function ngramRamNote(measured: Measured | null, saved: Profile['pleIo']): string {
  if (!measured || saved === 'ram') return ''
  const left = measured.ramTotalMib - measured.ramMib - 20_800
  if (left < 1024) return ' This PC does not have the RAM for it: keep it on the SSD.'
  return left < 8192 ? ` On this PC only about ${gb(left)} of RAM would be left for everything else.` : ''
}

/** One plain choice: a few buttons, the chosen one marked, and a line on what it means. */
function Choice<T extends string | number | null>({ label, hint, options, value, onPick, format }: { label: string; hint: string; options: T[]; value: T; onPick: (v: T) => void; format: (v: T) => string }): React.JSX.Element {
  // A value set under Advanced that is none of the buttons shows as one more, marked.
  const shown = options.includes(value) ? options : [...options, value]
  return (
    <div className="choice">
      <span className="choice-label">{label}</span>
      <div>
        <div className="segmented">
          {shown.map((o) => (
            <button key={String(o)} className={o === value ? 'on' : undefined} onClick={() => onPick(o)}>{format(o)}</button>
          ))}
        </div>
        <div className="choice-hint">{hint}</div>
      </div>
    </div>
  )
}

/** What the profile used at its last start, against this PC's VRAM and RAM, with a word when RAM gets tight. */
function OnThisPc({ measured, running, ngramInRam }: { measured: Measured | null; running: boolean; ngramInRam: boolean }): React.JSX.Element {
  if (!measured) {
    return (
      <Section label="On this PC">
        <div className="muted small">{running ? 'Measured a few seconds after it is ready.' : 'Measured at its next start: how much VRAM and RAM it takes here.'}</div>
      </Section>
    )
  }
  const ramLeft = measured.ramTotalMib - measured.ramMib
  const tight = ramLeft < 8192
  return (
    <Section label="On this PC" aside={<span className="muted small">measured {new Date(measured.at).toLocaleString()}</span>}>
      <div className="usage">
        <Usage label="VRAM" used={measured.vramMib} total={measured.vramTotalMib} />
        <Usage label="RAM" used={measured.ramMib} total={measured.ramTotalMib} tight={tight} />
      </div>
      {tight ? (
        <div className="note warn">
          Only {gb(ramLeft)} of RAM is left for everything else. {ngramInRam ? 'The n-gram table on the SSD frees the most (about 20 GB); fewer' : 'Fewer'} requests
          at once, a shorter context, no images or a smaller conversation cache (Advanced) use less.
        </div>
      ) : null}
    </Section>
  )
}

function Usage({ label, used, total, tight = false }: { label: string; used: number; total: number; tight?: boolean }): React.JSX.Element {
  return (
    <div className={`usage-row${tight ? ' tight' : ''}`}>
      <span className="label">{label}</span>
      <div className="bar"><div className="bar-fill" style={{ width: `${Math.min(100, (used / total) * 100)}%` }} /></div>
      <span className="mono small">{gb(used)} of {gb(total)}</span>
    </div>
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
