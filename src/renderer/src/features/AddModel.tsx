import { useEffect, useState } from 'react'
import type { HfLookup } from '@shared/ipc'
import { Button, errorText, formatBytes, Progress, Section, TextInput, Toggle } from '../components/ui'
import { clearTask, useApp } from '../store'

/**
 * Add a model from Hugging Face: paste a link, pick one of the repository's .basalt packs, choose
 * where it goes. The download runs in parallel ranges, can be paused and resumed, and is checked
 * against the SHA-256 the repository published.
 */
export function AddModel({ onClose, onAdded, initialLink }: { onClose: () => void; onAdded: (path: string) => void; initialLink?: string }): React.JSX.Element {
  const task = useApp((s) => s.tasks['download'])
  const settings = useApp((s) => s.settings)
  const profiles = settings?.profiles ?? []
  const [link, setLink] = useState(initialLink ?? '')
  const [lookup, setLookup] = useState<HfLookup | null>(null)
  const [pick, setPick] = useState<string | null>(null)
  const [destDir, setDestDir] = useState('')
  const [free, setFree] = useState<number | null>(null)
  const [starters, setStarters] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)

  const running = !!task && !task.done
  const pack = lookup?.repo.packs.find((p) => p.path === pick) ?? null
  const partial = pack && destDir === lookup?.defaultDir ? (lookup.partial[pack.path] ?? 0) : 0
  const needed = pack ? pack.bytes - partial : 0

  // A suggestion opens the panel with its repository already looked up.
  useEffect(() => {
    if (initialLink) {
      setLink(initialLink)
      void find(initialLink)
    }
  }, [initialLink])

  useEffect(() => {
    if (!destDir) return
    let live = true
    void window.api.diskFree(destDir).then((f) => live && setFree(f))
    return () => {
      live = false
    }
  }, [destDir])

  const find = async (target = link): Promise<void> => {
    setError(null)
    setDone(null)
    // The last download's outcome belongs to that download, not to this lookup.
    if (task?.done) clearTask('download')
    setBusy(true)
    try {
      const r = await window.api.lookupModel(target)
      setLookup(r)
      setDestDir(r.defaultDir)
      // The pack the link named, else one already started, else the smallest.
      const started = Object.keys(r.partial)[0]
      setPick(r.repo.preselect ?? started ?? r.repo.packs[0]?.path ?? null)
      setStarters(!profiles.some((p) => r.repo.packs.some((pk) => p.model.toLowerCase().endsWith(pk.path.split('/').pop()?.toLowerCase() ?? '\0'))))
    } catch (e) {
      setLookup(null)
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const start = async (): Promise<void> => {
    if (!lookup || !pack) return
    setError(null)
    clearTask('download')
    try {
      const path = await window.api.downloadModel({ repo: lookup.repo.repo, revision: lookup.repo.revision, gated: lookup.repo.gated, pack, destDir, addStarterProfiles: starters })
      setDone(path)
      onAdded(path)
    } catch (e) {
      setError(errorText(e))
      // A paused or broken download can be resumed: refresh what is already there.
      try {
        setLookup(await window.api.lookupModel(link))
      } catch {
        // keep the old listing
      }
    }
  }

  return (
    <Section label="Add a model from Hugging Face" aside={<Button kind="ghost" onClick={onClose} disabled={running}>Close</Button>}>
      <p className="lede">
        Paste the link of a repository with .basalt packs, e.g. <span className="mono">https://huggingface.co/nokeepai/Qwen4-35B-A3B-Unbound-Basalt</span>, or a link to one
        file in it. Repositories with only GGUF files need converting with Basalt's tools/convert first.
      </p>
      <div className="row">
        <span className="grow-input">
          <TextInput mono value={link} placeholder="https://huggingface.co/owner/name" onChange={setLink} />
        </span>
        <Button onClick={find} disabled={!link.trim() || busy || running}>{busy ? 'Looking…' : 'Look up'}</Button>
      </div>
      {error ? <div className="banner err" style={{ marginTop: 14 }}>{error}</div> : null}

      {lookup ? (
        <div className="add-model">
          <div className="muted small mono">
            {lookup.repo.repo} · commit {lookup.repo.revision.slice(0, 10)}{lookup.repo.gated ? ' · gated (uses your hf login)' : ''}
            {lookup.repo.configs.length ? ` · ships ${lookup.repo.configs.join(', ')}` : ''}
          </div>
          <div className="pack-pick">
            {lookup.repo.packs.map((p) => {
              const have = lookup.partial[p.path] ?? 0
              return (
                <label key={p.path} className={`pick${pick === p.path ? ' on' : ''}`}>
                  <input type="radio" name="pack" checked={pick === p.path} onChange={() => setPick(p.path)} disabled={running} />
                  <span className="pick-name">{p.path}</span>
                  <span className="mono small muted">{formatBytes(p.bytes)}{have ? ` · ${Math.round((have / p.bytes) * 100)}% downloaded` : ''}</span>
                </label>
              )
            })}
          </div>
          <div className="field">
            <span className="muted small">Save to</span>
            <span className="value">{destDir}</span>
            <Button kind="ghost" disabled={running} onClick={async () => {
              const dir = await window.api.pickFolder('Where should the model go?')
              if (dir) setDestDir(dir)
            }}>Change</Button>
          </div>
          {free !== null && pack ? (
            <div className={`note ${free < needed ? 'err' : 'muted'}`}>
              {formatBytes(free)} free on that drive{free < needed ? ` — not enough: ${formatBytes(needed)} needed` : ''}.
            </div>
          ) : null}
          <div className="stack" style={{ marginTop: 14 }}>
            <Toggle checked={starters} onChange={setStarters} label='Create "Full speed" and "Shared GPU" profiles for it' />
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            {running ? (
              <Button kind="ghost" onClick={() => window.api.pauseDownload()}>Pause</Button>
            ) : (
              <Button onClick={start} disabled={!pack || (free !== null && free < needed)}>
                {partial ? `Resume (${formatBytes(partial)} of ${formatBytes(pack?.bytes ?? 0)} done)` : `Download${pack ? ` (${formatBytes(pack.bytes)})` : ''}`}
              </Button>
            )}
          </div>
          {task ? <div style={{ marginTop: 14 }}><Progress task={task} /></div> : null}
          {done ? <div className="note ok">Downloaded and verified: {done}</div> : null}
        </div>
      ) : null}
    </Section>
  )
}
