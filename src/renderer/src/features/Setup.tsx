import { useEffect, useState } from 'react'
import type { BasaltCandidate, CheckResult, ModelSuggestion, PackInfo } from '@shared/ipc'
import { CheckList, fixAll, INSTALL_FIXES } from '../components/CheckList'
import { Button, errorText, formatBytes, Progress, Toggle } from '../components/ui'
import { clearTask, setOverlay, useApp } from '../store'
import { AddModel } from './AddModel'
import { DownloadsPanel } from '../components/DownloadsPanel'

type Step = 'welcome' | 'basalt' | 'checks' | 'model' | 'profiles' | 'done'
const STEPS: { id: Step; label: string }[] = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'basalt', label: 'Basalt' },
  { id: 'checks', label: 'Requirements' },
  { id: 'model', label: 'Model' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'done', label: 'Ready' }
]

/**
 * The first-run setup: find or install Basalt, get its requirements in place, pick or download a model,
 * create profiles. Every step can be skipped; all of it can be done later on the pages too.
 */
export function Setup({ onClose, onTour }: { onClose: () => void; onTour: () => void }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [step, setStep] = useState<Step>('welcome')
  const [model, setModel] = useState<string | null>(null)

  useEffect(() => {
    setOverlay(true)
    return () => setOverlay(false)
  }, [])

  const finish = async (): Promise<void> => {
    if (settings) await window.api.updateSettings({ app: { ...settings.app, setupDone: true } })
    onClose()
  }

  const index = STEPS.findIndex((s) => s.id === step)
  const go = (delta: number): void => setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, index + delta))]?.id ?? 'welcome')

  return (
    <div className="setup">
      <div className="setup-rail">
        {STEPS.map((s, i) => (
          <div key={s.id} className={`setup-step${i === index ? ' on' : ''}${i < index ? ' past' : ''}`}>
            <span className="setup-num">{i < index ? '✓' : i + 1}</span>
            {s.label}
          </div>
        ))}
        <div className="setup-skip">
          <button className="link" onClick={finish}>Skip the setup</button>
        </div>
      </div>
      <div className="setup-body">
        {step === 'welcome' ? <Welcome onNext={() => go(1)} /> : null}
        {step === 'basalt' ? <BasaltStep onNext={() => go(1)} onBack={() => go(-1)} /> : null}
        {step === 'checks' ? <ChecksStep onNext={() => go(1)} onBack={() => go(-1)} /> : null}
        {step === 'model' ? <ModelStep model={model} setModel={setModel} onNext={() => go(1)} onBack={() => go(-1)} /> : null}
        {step === 'profiles' ? <ProfilesStep model={model} onNext={() => go(1)} onBack={() => go(-1)} /> : null}
        {step === 'done' ? <DoneStep onFinish={finish} onTour={async () => {
          await finish()
          onTour()
        }} /> : null}
      </div>
    </div>
  )
}

function Nav({ onBack, onNext, nextLabel = 'Continue', nextDisabled }: { onBack?: () => void; onNext: () => void; nextLabel?: string; nextDisabled?: boolean }): React.JSX.Element {
  return (
    <div className="setup-nav">
      {onBack ? <Button kind="ghost" onClick={onBack}>Back</Button> : <span />}
      <Button onClick={onNext} disabled={nextDisabled}>{nextLabel}</Button>
    </div>
  )
}

function Welcome({ onNext }: { onNext: () => void }): React.JSX.Element {
  return (
    <>
      <h1 className="setup-title">Welcome to basaltctl</h1>
      <p className="lede">
        basaltctl runs <b>Basalt</b>, a local inference engine for large language models on NVIDIA Blackwell GPUs (RTX 50-series), and keeps it
        easy: profiles instead of config files, one click to start, live GPU readings, updates, energy costs and client setup.
      </p>
      <p className="lede">This setup takes a few minutes. It will:</p>
      <ol className="setup-list">
        <li>find Basalt on this PC, or install it;</li>
        <li>check what Basalt needs (driver, CUDA libraries, Python) and install what is missing, without admin rights where possible;</li>
        <li>let you pick a model you have, or download one;</li>
        <li>create ready-made profiles for it.</li>
      </ol>
      <p className="muted small">Everything it changes stays in the Basalt folder you choose and in basaltctl's settings file (%APPDATA%\basaltctl). You can skip any step and do it later on the pages.</p>
      <Nav onNext={onNext} nextLabel="Start" />
    </>
  )
}

function BasaltStep({ onNext, onBack }: { onNext: () => void; onBack: () => void }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const task = useApp((s) => s.tasks['setup'])
  const [found, setFound] = useState<BasaltCandidate[] | null>(null)
  const [target, setTarget] = useState('')
  const [error, setError] = useState<string | null>(null)
  const installing = !!task && !task.done

  useEffect(() => {
    void window.api.findBasalt().then(setFound)
    void window.api.defaultBasaltDir().then(setTarget)
  }, [])

  const use = async (dir: string): Promise<void> => {
    await window.api.updateSettings({ basaltDir: dir })
  }

  const install = async (): Promise<void> => {
    setError(null)
    clearTask('setup')
    try {
      await window.api.installBasalt(target)
      setFound(await window.api.findBasalt())
    } catch (e) {
      setError(errorText(e))
    }
  }

  const current = settings?.basaltDir ?? null
  return (
    <>
      <h1 className="setup-title">Basalt</h1>
      <p className="lede">basaltctl controls a Basalt release folder (the one with bin\basalt.exe). It looked beside this app, in the usual folders on each drive and in Downloads.</p>
      {found === null ? <div className="muted">Looking for Basalt…</div> : null}
      {found?.length ? (
        <div className="pack-pick">
          {found.map((c) => (
            <label key={c.dir} className={`pick${current?.toLowerCase() === c.dir.toLowerCase() ? ' on' : ''}`}>
              <input type="radio" name="basalt" checked={current?.toLowerCase() === c.dir.toLowerCase()} onChange={() => void use(c.dir)} />
              <span className="pick-name">{c.dir}</span>
              <span className={`mono small ${c.version ? 'ok-text' : 'err-text'}`}>{c.version ?? 'cannot start yet'}</span>
            </label>
          ))}
        </div>
      ) : null}
      {found && !found.length ? <div className="note warn">No Basalt found on this PC.</div> : null}
      <div className="row" style={{ margin: '6px 0 26px' }}>
        <Button kind="ghost" onClick={async () => {
          const dir = await window.api.pickFolder('Select the Basalt folder (the one that holds bin\\basalt.exe)')
          if (dir) {
            await use(dir)
            setFound(await window.api.findBasalt())
          }
        }}>Choose another folder</Button>
      </div>

      <h2 className="label">Or install Basalt</h2>
      <p className="lede">Downloads the latest Windows release from GitHub (about 80 MB) into a new folder.</p>
      <div className="field">
        <span className="value">{target}</span>
        <Button kind="ghost" disabled={installing} onClick={async () => {
          const dir = await window.api.pickFolder('Where should Basalt go? (a new or empty folder)')
          if (dir) setTarget(dir)
        }}>Change</Button>
        <Button disabled={installing || !target} onClick={install}>Install Basalt here</Button>
      </div>
      {task ? <div style={{ marginTop: 14 }}><Progress task={task} /></div> : null}
      {error ? <div className="banner err" style={{ marginTop: 14 }}>{error}</div> : null}
      <Nav onBack={onBack} onNext={onNext} nextDisabled={!current || installing} />
    </>
  )
}

function ChecksStep({ onNext, onBack }: { onNext: () => void; onBack: () => void }): React.JSX.Element {
  const task = useApp((s) => s.tasks['fix'])
  const [results, setResults] = useState<CheckResult[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const recheck = async (): Promise<void> => setResults(await window.api.runChecks(null))
  useEffect(() => {
    void recheck()
  }, [])

  const fixable = results?.filter((r) => r.status === 'fail' && r.fix && INSTALL_FIXES.includes(r.fix)) ?? []
  const problems = results?.filter((r) => r.status === 'fail') ?? []
  const busy = !!task && !task.done

  return (
    <>
      <h1 className="setup-title">Requirements</h1>
      <p className="lede">
        What Basalt needs on this PC. The CUDA libraries come from NVIDIA's own packages and go into Basalt's bin folder; Python is a portable copy inside the
        Basalt folder. Only the Visual C++ runtime installs system-wide (Windows asks once). The NVIDIA driver itself has to come from nvidia.com.
      </p>
      {fixable.length > 1 ? (
        <div className="row" style={{ marginBottom: 14 }}>
          <Button disabled={busy} onClick={async () => {
            setError(await fixAll(results ?? []))
            await recheck()
          }}>Fix all ({fixable.length})</Button>
        </div>
      ) : null}
      {error ? <div className="banner err">{error}</div> : null}
      {results === null ? <div className="muted">Checking…</div> : <CheckList results={results} onRecheck={recheck} />}
      {results && problems.length ? <p className="note warn">{problems.length} problem{problems.length > 1 ? 's' : ''} left: Basalt will not start until they are solved. You can continue and come back on the Checks page.</p> : null}
      {results && !problems.length ? <p className="note ok">Everything Basalt needs is in place.</p> : null}
      <Nav onBack={onBack} onNext={onNext} nextDisabled={busy} />
    </>
  )
}

function ModelStep({ model, setModel, onNext, onBack }: { model: string | null; setModel: (m: string | null) => void; onNext: () => void; onBack: () => void }): React.JSX.Element {
  const [packs, setPacks] = useState<PackInfo[] | null>(null)
  const [suggestions, setSuggestions] = useState<ModelSuggestion[]>([])
  const [adding, setAdding] = useState<string | null>(null)
  const scan = async (): Promise<void> => {
    const list = await window.api.scanModels()
    setPacks(list)
    if (!model && list[0]) setModel(list[0].path)
  }
  useEffect(() => {
    void scan()
    void window.api.modelSuggestions().then(setSuggestions)
  }, [])
  const downloadTask = useApp((s) => s.tasks['download'])
  const downloading = !!downloadTask && !downloadTask.done

  return (
    <>
      <h1 className="setup-title">Model</h1>
      <p className="lede">Basalt runs models in its own .basalt format: one file per model, from a few GB to tens of GB.</p>
      {packs?.length ? (
        <>
          <h2 className="label">On this PC</h2>
          <div className="pack-pick">
            {packs.map((p) => (
              <label key={p.path} className={`pick${model === p.path ? ' on' : ''}`}>
                <input type="radio" name="model" checked={model === p.path} onChange={() => setModel(p.path)} />
                <span className="pick-name">{p.name}</span>
                <span className="mono small muted">{formatBytes(p.sizeBytes)}</span>
              </label>
            ))}
          </div>
        </>
      ) : packs ? <div className="note">No .basalt files on this PC yet.</div> : <div className="muted">Looking for models…</div>}

      <div style={{ marginTop: 22 }}>
        <DownloadsPanel onFinished={scan} />
      </div>
      {downloading ? (
        <p className="note">The download keeps running if you continue; its profiles are created when it finishes. You can also wait here.</p>
      ) : null}

      {adding !== null ? (
        <AddModel initialLink={adding || undefined} onClose={() => setAdding(null)} onStarted={() => setAdding(null)} onAdded={async (path) => {
          await scan()
          setModel(path)
        }} />
      ) : (
        <>
          <h2 className="label" style={{ marginTop: 26 }}>Download one</h2>
          <p className="lede">The models Basalt supports, from its own model list. Each opens its Hugging Face repository to choose a size.</p>
          <div className="suggestions">
            {suggestions.map((s) => (
              <button key={s.repo} className="suggestion" onClick={() => setAdding(`https://huggingface.co/${s.repo}`)}>
                <span className="pick-name">{s.name}</span>
                <span className="muted small">{s.context} context{s.note ? ` · ${s.note}` : ''}</span>
                <span className="mono small muted">{s.repo}</span>
              </button>
            ))}
            <button className="suggestion" onClick={() => setAdding('')}>
              <span className="pick-name">Another repository…</span>
              <span className="muted small">paste any Hugging Face link with .basalt files</span>
            </button>
          </div>
        </>
      )}
      <Nav onBack={onBack} onNext={onNext} nextLabel={model ? 'Continue' : 'Skip for now'} />
    </>
  )
}

function ProfilesStep({ model, onNext, onBack }: { model: string | null; onNext: () => void; onBack: () => void }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [starters, setStarters] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const existing = settings?.profiles.filter((p) => model && p.model.toLowerCase() === model.toLowerCase()) ?? []

  const next = async (): Promise<void> => {
    setError(null)
    try {
      if (model && starters && !existing.length) {
        const s = await window.api.addStarterProfiles(model)
        const first = s.profiles.find((p) => p.model.toLowerCase() === model.toLowerCase())
        if (first) await window.api.updateSettings({ activeProfileId: first.id })
      }
      onNext()
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <>
      <h1 className="setup-title">Profiles</h1>
      <p className="lede">
        A profile is a ready-to-start configuration of one model: how much context, how many requests at once, how much VRAM to leave free. You can have
        several per model and switch with one click.
      </p>
      {!model ? <div className="note">No model chosen: create profiles later on the Profiles page.</div> : existing.length ? (
        <div className="note ok">This model already has {existing.length} profile{existing.length > 1 ? 's' : ''}: {existing.map((p) => p.name).join(', ')}.</div>
      ) : (
        <>
          <Toggle checked={starters} onChange={setStarters} label="Create two starting profiles for it" />
          <div className="profile-cards">
            <div className="profile-card">
              <div className="pick-name">Full speed</div>
              <div className="muted small">512k context, 8 requests at once, almost all VRAM for the model. For when the PC is yours.</div>
            </div>
            <div className="profile-card">
              <div className="pick-name">Shared GPU</div>
              <div className="muted small">128k context, 4 requests at once, 12 GB VRAM left free for a game or Unreal running beside it.</div>
            </div>
          </div>
        </>
      )}
      {error ? <div className="banner err">{error}</div> : null}
      <Nav onBack={onBack} onNext={next} />
    </>
  )
}

function DoneStep({ onFinish, onTour }: { onFinish: () => Promise<void>; onTour: () => Promise<void> }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const active = settings?.profiles.find((p) => p.id === settings.activeProfileId)
  const [started, setStarted] = useState(false)
  return (
    <>
      <h1 className="setup-title">Ready</h1>
      <p className="lede">
        {active ? <>Your active profile is <b>{active.name}</b>. Start it from the Server page whenever you like; Basalt's own console appears there once the model is loaded.</> : 'Add a model and a profile when you are ready; the Models and Profiles pages have everything.'}
      </p>
      <p className="lede">Connecting tools such as Claude Code or Hermes: the Clients page has the settings to paste. Help is behind the ? in the title bar.</p>
      <div className="row" style={{ marginTop: 24 }}>
        {active ? (
          <Button kind={started ? 'ghost' : 'accent'} disabled={started} onClick={async () => {
            setStarted(true)
            await window.api.serverStart(active.id)
          }}>{started ? 'Starting…' : `Start ${active.name}`}</Button>
        ) : null}
        <Button onClick={onTour}>Show me around</Button>
        <Button kind="ghost" onClick={onFinish}>Finish</Button>
      </div>
    </>
  )
}
