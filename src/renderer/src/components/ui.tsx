import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TaskProgress } from '@shared/ipc'

export function Section({ label, aside, children }: { label: ReactNode; aside?: ReactNode; children: ReactNode }): React.JSX.Element {
  return (
    <section className="section">
      <div className="section-head">
        <h2 className="label">{label}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function Button({ children, onClick, disabled, kind = 'accent', title }: { children: ReactNode; onClick?: () => void | Promise<unknown>; disabled?: boolean; kind?: 'accent' | 'ghost' | 'danger'; title?: string }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  return (
    <button
      className={`btn ${kind}`}
      title={title}
      disabled={disabled || busy}
      onClick={async () => {
        if (!onClick) return
        setBusy(true)
        try {
          await onClick()
        } finally {
          setBusy(false)
        }
      }}
    >
      {children}
    </button>
  )
}

export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }): React.JSX.Element {
  return (
    <label className={`field-row${wide ? ' wide' : ''}`}>
      <span className="field-label">{label}</span>
      <span className="field-control">{children}</span>
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  )
}

/**
 * A number field with the app's own stepper in place of the browser's spinner. Stepping an empty field starts
 * from the number its placeholder shows (a model's default, "1 (model)"), else from min or 0.
 */
export function NumberInput({ value, onChange, min, max, step, placeholder, nullable }: { value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; placeholder?: string; nullable?: boolean }): React.JSX.Element {
  const by = step ?? 1
  const shown = Number.parseFloat(placeholder ?? '')
  const from = value ?? (Number.isFinite(shown) ? shown : (min ?? 0))
  // Rounded to the step's decimals, so 0.1 steps give 0.3, not 0.30000000000000004.
  const decimals = (String(by).split('.')[1] ?? '').length
  const clamp = (v: number): number => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v))
  const stepBy = (dir: 1 | -1): void => onChange(clamp(Number((from + dir * by).toFixed(decimals))))
  return (
    <span className="number-input">
      <input
        className="input mono"
        type="number"
        value={value ?? ''}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        onChange={(e) => {
          const raw = e.target.value
          if (raw === '') return onChange(nullable ? null : (min ?? 0))
          const v = Number(raw)
          if (Number.isFinite(v)) onChange(v)
        }}
      />
      <span className="number-step">
        <button type="button" tabIndex={-1} aria-label="Increase" disabled={max !== undefined && value !== null && value >= max} onClick={(e) => { e.preventDefault(); stepBy(1) }}>
          <svg viewBox="0 0 8 8" aria-hidden><path d="M1.5 5.2 4 2.7l2.5 2.5" /></svg>
        </button>
        <button type="button" tabIndex={-1} aria-label="Decrease" disabled={min !== undefined && value !== null && value <= min} onClick={(e) => { e.preventDefault(); stepBy(-1) }}>
          <svg viewBox="0 0 8 8" aria-hidden><path d="M1.5 2.8 4 5.3l2.5-2.5" /></svg>
        </button>
      </span>
    </span>
  )
}

export function TextInput({ value, onChange, placeholder, mono }: { value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean }): React.JSX.Element {
  return <input className={`input${mono ? ' mono' : ''}`} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
}

export function Select<T extends string>({ value, options, onChange }: { value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void }): React.JSX.Element {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }): React.JSX.Element {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-box" aria-hidden />
      <span>{label}</span>
    </label>
  )
}

export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: { id: T; label: string; count?: ReactNode }[]; onChange: (v: T) => void }): React.JSX.Element {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} onClick={() => onChange(t.id)}>
          {t.label}
          {t.count !== undefined ? <span className="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  )
}

export function Progress({ task }: { task: TaskProgress | undefined }): React.JSX.Element | null {
  if (!task) return null
  const pct = task.fraction === null ? null : Math.round(task.fraction * 100)
  return (
    <div className="progress">
      <div className="progress-track">
        <div className={`progress-fill${pct === null && !task.done ? ' indeterminate' : ''}${task.error ? ' err' : ''}`} style={{ width: pct === null ? (task.done ? '100%' : '30%') : `${pct}%` }} />
      </div>
      <div className={`note${task.error ? ' err' : task.done ? ' ok' : ''}`}>{task.error ?? task.message}</div>
    </div>
  )
}

/** A code box with a copy button: the copy icon turns into a drawn checkmark for a moment. */
export function Copyable({ text, label = 'Copy' }: { text: string; label?: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current)
  }, [])
  return (
    <div className="copyable">
      <pre className="code">{text}</pre>
      <button
        className={`copy-btn${copied ? ' copied' : ''}`}
        aria-label={copied ? 'Copied' : label}
        onClick={async () => {
          await window.api.copy(text)
          setCopied(true)
          if (timer.current) window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => setCopied(false), 1800)
        }}
      >
        {copied ? (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path className="check-path" d="M3 8.5l3.2 3.2L13 4.8" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
            <path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" />
          </svg>
        )}
        <span>{copied ? 'Copied' : label}</span>
      </button>
    </div>
  )
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`
  return `${(bytes / 1024).toFixed(0)} KiB`
}

export function formatNumber(n: number, digits = 0): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
}

export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(Math.round(n))
}

export function errorText(error: unknown): string {
  const message = (error as Error)?.message ?? String(error)
  // ipcRenderer.invoke wraps main-process errors: "Error invoking remote method 'x': Error: message".
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
