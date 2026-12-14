import { useEffect, useState } from 'react'
import type { PackInfo, RemoteCheck, VerifyResult } from '@shared/ipc'
import { Button, errorText, formatBytes, Progress, Section, TextInput } from '../components/ui'
import { clearTask, useApp } from '../store'
import { AddModel } from './AddModel'
import { DownloadsPanel } from '../components/DownloadsPanel'

export function ModelsPage(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const verifyTask = useApp((s) => s.tasks['verify'])
  const [packs, setPacks] = useState<PackInfo[] | null>(null)
  const [verified, setVerified] = useState<Record<string, VerifyResult>>({})
  const [remote, setRemote] = useState<Record<string, RemoteCheck>>({})
  const [repoEdit, setRepoEdit] = useState<Record<string, string>>({})
  const [verifying, setVerifying] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const scan = (): void => void window.api.scanModels().then(setPacks)
  // A finished download records its checksum, so the list also reloads when one completes, on any page.
  const downloadedCount = settings ? Object.keys(settings.models.checksums).length : 0
  useEffect(scan, [settings?.basaltDir, settings?.models.extraDirs.length, settings?.models.extraFiles.length, settings?.profiles.length, downloadedCount])

  if (!settings) return <div />

  const saveRepo = async (path: string, repo: string): Promise<void> => {
    const repos = { ...settings.models.repos }
    if (repo.trim()) repos[path] = repo.trim()
    else delete repos[path]
    await window.api.updateSettings({ models: { ...settings.models, repos } })
    scan()
  }

  const handAdded = (path: string): boolean => settings.models.extraFiles.some((f) => f.toLowerCase() === path.toLowerCase())

  return (
    <>
      <DownloadsPanel onFinished={scan} />
      {adding ? <AddModel onClose={() => setAdding(false)} onStarted={() => setAdding(false)} onAdded={scan} /> : null}
      <Section
        label="Model files"
        aside={
          <div className="row">
            {!adding ? <Button onClick={() => setAdding(true)}>Add model</Button> : null}
            <Button kind="ghost" title="One .basalt file, wherever it is" onClick={() => window.api.addModelFile()}>Add file</Button>
            <Button kind="ghost" title="A folder searched for .basalt files, e.g. on another drive" onClick={async () => {
              const dir = await window.api.pickFolder('Add a folder to search for .basalt files')
              if (dir) await window.api.updateSettings({ models: { ...settings.models, extraDirs: [...settings.models.extraDirs, dir] } })
            }}>Add folder</Button>
            <Button kind="ghost" onClick={scan}>Rescan</Button>
          </div>
        }
      >
        <p className="lede">
          A .basalt pack is one self-contained file: weights, tokenizer, drafters and vision tower. Listed here: packs in the Basalt folder
          {settings.models.extraDirs.length ? `, in ${settings.models.extraDirs.join(', ')}` : ''}, added by hand, or used by a profile. Packs from
          <span className="mono"> hf download</span> or Add model carry their SHA-256, so they can be verified and compared with the repository.
        </p>
        {error ? <div className="banner err">{error}</div> : null}
        {verifyTask && !verifyTask.done ? <Progress task={verifyTask} /> : null}
        {packs === null ? <div className="muted">Scanning…</div> : null}
        {packs?.length === 0 ? <div className="empty">No .basalt files found.</div> : null}
        {packs?.map((p) => {
          const v = verified[p.path]
          const r = remote[p.path]
          const repo = repoEdit[p.path] ?? p.repo ?? ''
          return (
            <div key={p.path} className="pack">
              <div className="pack-head">
                <div>
                  <div className="pack-name">{p.name}</div>
                  <div className="muted mono small">{p.path}</div>
                </div>
                <div className="pack-size mono">{formatBytes(p.sizeBytes)}</div>
              </div>
              <div className="pack-meta small">
                <span>{p.usedBy.length ? `Used by ${p.usedBy.join(', ')}` : <span className="muted">No profile uses it</span>}</span>
                <span className="muted">· {new Date(p.modifiedAt).toLocaleDateString()}</span>
                <span className="muted">· {p.expectedSha256 ? `SHA-256 ${p.expectedSha256.slice(0, 12)}…` : 'no recorded checksum'}</span>
              </div>
              <div className="row wrap">
                <Button kind="ghost" disabled={verifying !== null} onClick={async () => {
                  setError(null)
                  setVerifying(p.path)
                  clearTask('verify')
                  try {
                    const res = await window.api.verifyModel(p.path)
                    setVerified({ ...verified, [p.path]: res })
                  } catch (e) {
                    setError(errorText(e))
                  } finally {
                    setVerifying(null)
                  }
                }}>{verifying === p.path ? 'Verifying…' : 'Verify checksum'}</Button>
                <Button kind="ghost" onClick={() => window.api.openPath(p.path.replace(/[\\/][^\\/]+$/, ''))}>Open folder</Button>
                {handAdded(p.path) ? <Button kind="ghost" title="The file stays on disk" onClick={() => window.api.removeModelFile(p.path)}>Remove from list</Button> : null}
                <span className="repo-field">
                  <TextInput mono placeholder="Hugging Face repo, e.g. nokeepai/Qwen4-35B-A3B-Unbound-Basalt" value={repo} onChange={(val) => setRepoEdit({ ...repoEdit, [p.path]: val })} />
                </span>
                {repo !== (p.repo ?? '') ? <Button kind="ghost" onClick={() => saveRepo(p.path, repo)}>Save repo</Button> : null}
                {p.repo ? (
                  <Button kind="ghost" onClick={async () => {
                    setError(null)
                    try {
                      setRemote({ ...remote, [p.path]: await window.api.checkModelRemote(p.path) })
                    } catch (e) {
                      setError(errorText(e))
                    }
                  }}>Check for update</Button>
                ) : null}
              </div>
              {v ? (
                <div className={`note ${v.matches === false ? 'err' : 'ok'}`}>
                  {v.matches === true ? 'Checksum matches the download record.' : v.matches === false ? 'Checksum does NOT match: the file is damaged or was changed. Download it again.' : 'Hashed; nothing recorded to compare with.'} <span className="muted">{v.sha256}</span>
                </div>
              ) : null}
              {r ? (
                <div className={`note ${r.error ? 'warn' : r.updateAvailable ? 'warn' : 'ok'}`}>
                  {r.error ?? (r.updateAvailable ? `A different version is on ${r.repo}'s main branch. Download it with: hf download ${r.repo} ${p.name} --local-dir "<folder>"` : r.updateAvailable === false ? 'Up to date with the repository.' : 'The repository has the file, but there is no local checksum to compare.')}
                </div>
              ) : null}
            </div>
          )
        })}
      </Section>
      {settings.models.extraDirs.length ? (
        <Section label="Extra folders">
          {settings.models.extraDirs.map((d) => (
            <div key={d} className="row">
              <span className="mono small">{d}</span>
              <Button kind="ghost" onClick={() => window.api.updateSettings({ models: { ...settings.models, extraDirs: settings.models.extraDirs.filter((x) => x !== d) } })}>Remove</Button>
            </div>
          ))}
        </Section>
      ) : null}
    </>
  )
}
