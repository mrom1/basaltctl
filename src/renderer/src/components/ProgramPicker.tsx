import { useEffect, useState } from 'react'
import type { RunningProgram } from '@shared/ipc'
import { Button, TextInput } from './ui'

const same = (a: string, b: string): boolean => a.toLowerCase().replace(/\.exe$/, '') === b.toLowerCase().replace(/\.exe$/, '')

/**
 * The programs GPU handoff watches: chips with a remove button, and three ways to add one — pick it from
 * what runs now (most VRAM first), browse for its .exe, or type its name.
 */
export function ProgramPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [running, setRunning] = useState<RunningProgram[] | null>(null)
  const [typed, setTyped] = useState('')

  const load = (): void => {
    setRunning(null)
    void window.api.runningPrograms().then(setRunning)
  }
  useEffect(() => {
    if (open) load()
  }, [open])

  const add = (exe: string): void => {
    const name = exe.trim()
    if (!name || value.some((v) => same(v, name))) return
    onChange([...value, /\.exe$/i.test(name) ? name : `${name}.exe`])
  }
  const remove = (exe: string): void => onChange(value.filter((v) => !same(v, exe)))

  return (
    <div className="picker">
      {value.length ? (
        <div className="chips">
          {value.map((v) => (
            <span key={v} className="prog-chip">
              {v}
              <button aria-label={`Remove ${v}`} title="Remove" onClick={() => remove(v)}>×</button>
            </span>
          ))}
        </div>
      ) : (
        <div className="muted small">No programs yet. Start the game or app you want Basalt to step aside for, then add it from the list of running programs.</div>
      )}

      <div className="row wrap" style={{ marginTop: 10 }}>
        <Button kind={open ? 'ghost' : 'accent'} onClick={() => setOpen(!open)}>{open ? 'Hide running programs' : 'Add a running program'}</Button>
        <Button kind="ghost" onClick={async () => {
          const path = await window.api.pickFile('Select the program (.exe) Basalt should step aside for', ['exe'])
          if (path) add(path.split(/[\\/]/).pop() ?? path)
        }}>Browse for .exe…</Button>
        <span className="row">
          <TextInput mono value={typed} placeholder="or type a name, e.g. Game.exe" onChange={setTyped} />
          <Button kind="ghost" disabled={!typed.trim()} onClick={() => {
            add(typed)
            setTyped('')
          }}>Add</Button>
        </span>
      </div>

      {open ? (
        <div className="running">
          <div className="running-head">
            <span className="muted small">Running now, most VRAM first. Click to add or remove.</span>
            <button className="link small" onClick={load}>Refresh</button>
          </div>
          {running === null ? <div className="muted small">Reading the running programs…</div> : null}
          {running?.length === 0 ? <div className="muted small">No programs with a window found.</div> : null}
          {running?.map((p) => {
            const chosen = value.some((v) => same(v, p.exe))
            const max = Math.max(1, ...running.map((r) => r.vramMib))
            return (
              <button key={p.exe} className={`running-row${chosen ? ' on' : ''}`} onClick={() => (chosen ? remove(p.exe) : add(p.exe))}>
                <span className="running-check">{chosen ? '✓' : '+'}</span>
                <span className="running-name">
                  <span className="mono">{p.exe}</span>
                  {p.title ? <span className="muted small">{p.title}</span> : null}
                </span>
                <span className="running-vram">
                  <span className="bar"><span className="bar-fill" style={{ width: `${(p.vramMib / max) * 100}%` }} /></span>
                  <span className="mono small">{p.vramMib >= 1024 ? `${(p.vramMib / 1024).toFixed(1)} GiB` : p.vramMib ? `${p.vramMib} MiB` : '–'}</span>
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
