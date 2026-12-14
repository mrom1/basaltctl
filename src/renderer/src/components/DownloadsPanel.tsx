import { useEffect, useState } from 'react'
import type { DownloadStatus } from '@shared/ipc'
import { clearTask, useApp } from '../store'
import { Button, errorText, formatBytes, Progress, Section } from './ui'

const nameOf = (d: DownloadStatus): string => d.request.pack.path.split('/').pop() ?? d.request.pack.path

/**
 * Model downloads that have not finished: the one running now, and paused or cut-off ones (they are
 * kept in the settings, so they survive switching pages, closing the app and crashes). Shown on the
 * Models page and in the setup, independent of the Add model form.
 */
export function DownloadsPanel({ onFinished }: { onFinished?: () => void }): React.JSX.Element | null {
  const task = useApp((s) => s.tasks['download'])
  const pending = useApp((s) => s.settings?.models.downloads)
  const [list, setList] = useState<DownloadStatus[]>([])
  const [confirm, setConfirm] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = (): void => void window.api.downloads().then(setList)
  // The list changes when a download starts, finishes or is discarded (settings) and when one stops (task).
  useEffect(refresh, [pending, task?.done])
  useEffect(() => {
    if (task?.done && !task.error) onFinished?.()
  }, [task?.done, task?.error])

  if (!list.length) return null
  const anyRunning = list.some((d) => d.running)

  return (
    <Section label="Downloads">
      {error ? <div className="banner err">{error}</div> : null}
      {list.map((d) => {
        const total = d.request.pack.bytes
        return (
          <div key={d.key} className="download">
            <div className="download-head">
              <div>
                <div className="pack-name">{nameOf(d)}</div>
                <div className="muted mono small">{d.request.repo} → {d.request.destDir}</div>
              </div>
              <div className="row">
                {d.running ? (
                  <Button kind="ghost" onClick={() => window.api.pauseDownload()}>Pause</Button>
                ) : (
                  <Button disabled={anyRunning} title={anyRunning ? 'One download runs at a time' : undefined} onClick={async () => {
                    setError(null)
                    clearTask('download')
                    // Not awaited: progress comes through the task; the promise ends with the download.
                    window.api.resumeDownload(d.key).catch(() => refresh())
                    setTimeout(refresh, 300)
                  }}>Resume</Button>
                )}
                {confirm === d.key ? (
                  <>
                    <Button kind="danger" onClick={async () => {
                      setConfirm(null)
                      try {
                        await window.api.discardDownload(d.key)
                      } catch (e) {
                        setError(errorText(e))
                      }
                      refresh()
                    }}>Delete {formatBytes(d.doneBytes)}</Button>
                    <Button kind="ghost" onClick={() => setConfirm(null)}>Keep</Button>
                  </>
                ) : (
                  <Button kind="ghost" onClick={() => setConfirm(d.key)}>Discard</Button>
                )}
              </div>
            </div>
            {d.running && task && !task.done ? (
              <Progress task={task} />
            ) : (
              <div className="progress">
                <div className="progress-track"><div className="progress-fill paused" style={{ width: `${(d.doneBytes / total) * 100}%` }} /></div>
                <div className="note">
                  {d.running ? 'Starting…' : `Paused at ${formatBytes(d.doneBytes)} of ${formatBytes(total)} (${Math.floor((d.doneBytes / total) * 100)}%). Resume continues where it stopped.`}
                </div>
                {d.error && !d.running ? <div className="note err">Stopped: {d.error}</div> : null}
              </div>
            )}
          </div>
        )
      })}
    </Section>
  )
}
