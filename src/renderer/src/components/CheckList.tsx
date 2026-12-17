import { useState } from 'react'
import type { CheckResult } from '@shared/ipc'
import { clearTask, useApp, useTaskLines } from '../store'
import { Button, errorText, Progress } from './ui'

const MARK: Record<CheckResult['status'], string> = { ok: 'OK', warn: 'Warning', fail: 'Problem', info: 'Info' }

/** Fixes that download or install something; "Fix all" runs these, not page links. */
export const INSTALL_FIXES = ['install-vcredist', 'install-cuda', 'install-venv']

/**
 * Check results with their fix buttons and the running fix's progress and output. Shared by Settings →
 * Checks and the setup.
 */
export function CheckList({ results, onRecheck }: { results: CheckResult[] | null; onRecheck: () => Promise<void> }): React.JSX.Element {
  const task = useApp((s) => s.tasks['fix'])
  const lines = useTaskLines('fix')
  const [error, setError] = useState<string | null>(null)
  const running = !!task && !task.done

  const fix = async (name: string): Promise<boolean> => {
    setError(null)
    clearTask('fix')
    try {
      await window.api.runFix(name)
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    }
  }

  return (
    <>
      {error ? <div className="banner err">{error}</div> : null}
      {running ? <Progress task={task} /> : null}
      {/* A failed fix keeps its output: the error names the cause, the lines show where it came from. */}
      {(running || error) && lines.length ? <pre className="code tail">{lines.slice(-10).join('\n')}</pre> : null}
      <div className="checks">
        {results?.map((r, i) => (
          <div key={`${r.id}-${i}`} className={`check ${r.status}`}>
            <span className={`check-mark ${r.status}`}>{MARK[r.status]}</span>
            <div className="check-body">
              <div className="check-label">{r.label}</div>
              <div className="check-detail">{r.detail}</div>
            </div>
            {r.fix ? (
              <Button kind={r.status === 'fail' ? 'accent' : 'ghost'} disabled={running} onClick={async () => {
                await fix(r.fix as string)
                await onRecheck()
              }}>{r.fixLabel}</Button>
            ) : null}
          </div>
        ))}
      </div>
    </>
  )
}

/** Runs every install fix the results ask for, one after another; stops at the first error. */
export async function fixAll(results: CheckResult[]): Promise<string | null> {
  const order = INSTALL_FIXES
  const wanted = results.filter((r) => r.status === 'fail' && r.fix && order.includes(r.fix)).sort((a, b) => order.indexOf(a.fix as string) - order.indexOf(b.fix as string))
  for (const r of wanted) {
    clearTask('fix')
    try {
      await window.api.runFix(r.fix as string)
    } catch (e) {
      return `${r.label}: ${errorText(e)}`
    }
  }
  return null
}
