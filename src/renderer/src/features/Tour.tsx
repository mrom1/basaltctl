import { useEffect, useLayoutEffect, useState } from 'react'
import { HANDOFF } from '@shared/branding'
import type { Target } from '../components/TitleBar'
import { setOverlay, useApp } from '../store'

interface TourStep {
  page: Target
  /** The title-bar button to point at. */
  nav: string
  title: string
  text: string
}

const STEPS: TourStep[] = [
  { page: 'server', nav: 'Server', title: 'Server', text: 'Start, stop or switch profiles here. Below: live GPU power and VRAM, Basalt\'s own console page while it runs, its console log, earlier runs and which programs use VRAM. When a start fails, the reason is shown in plain words.' },
  { page: 'profiles', nav: 'Profiles', title: 'Profiles', text: 'Each profile is one ready-to-start setup of a model: context length, how many requests at once, VRAM left free for other programs. Copy the Basalt config it writes, or benchmark it.' },
  { page: 'models', nav: 'Models', title: 'Models', text: 'Your .basalt files. Add one from a Hugging Face link (a fast, resumable download, checked against the repository\'s checksum), add a single file or a whole folder, verify files and check for newer versions.' },
  { page: 'clients', nav: 'Clients', title: 'Clients', text: 'Settings to paste into Claude Code, Codex, Hermes or any OpenAI-compatible tool, and a test button that sends one request.' },
  { page: 'energy', nav: 'Energy', title: 'Energy', text: 'What Basalt costs in electricity, and what the same tokens would cost from a paid API. The history chart zooms in: click a month for its days, a day for its hours. Set your price per kWh at the bottom.' },
  { page: 'settings:checks', nav: 'Settings', title: 'Settings: Checks', text: 'Everything Basalt needs on this PC: GPU and driver, CUDA libraries, Python, the port. Most problems have a fix button. They are checked in the background too: a red or amber dot on Settings means one needs a look.' },
  { page: 'settings:updates', nav: 'Settings', title: 'Settings: Updates', text: 'New Basalt and basaltctl releases with their notes. Updating Basalt keeps your Python environment, profiles and models, and the previous version stays for a one-click rollback.' },
  { page: 'settings:general', nav: 'Settings', title: 'Settings', text: `Also here: the Basalt folder, tray and autostart, crash restarts, ${HANDOFF} (Basalt steps aside while another program needs the GPU), network access and diagnostics.` }
]

/** A short guided walk through the pages: each step opens its page and points at its title-bar button. */
export function Tour({ onPage, onClose }: { onPage: (p: Target) => void; onClose: () => void }): React.JSX.Element | null {
  const settings = useApp((s) => s.settings)
  const [i, setI] = useState(0)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const step = STEPS[i]

  useEffect(() => {
    setOverlay(true)
    return () => setOverlay(false)
  }, [])

  useEffect(() => {
    if (step) onPage(step.page)
  }, [i])

  useLayoutEffect(() => {
    const find = (): void => {
      const el = [...document.querySelectorAll<HTMLElement>('.nav button')].find((b) => b.textContent?.trim() === step?.nav)
      setRect(el ? el.getBoundingClientRect() : null)
    }
    find()
    window.addEventListener('resize', find)
    return () => window.removeEventListener('resize', find)
  }, [i])

  const close = async (): Promise<void> => {
    if (settings && !settings.app.tourDone) await window.api.updateSettings({ app: { ...settings.app, tourDone: true } })
    onClose()
  }

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void close()
      if (e.key === 'ArrowRight') setI((n) => Math.min(STEPS.length - 1, n + 1))
      if (e.key === 'ArrowLeft') setI((n) => Math.max(0, n - 1))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  if (!step) return null
  const pad = 6
  const spot = rect ? { left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 } : null
  // The card sits under the highlighted button, kept inside the window.
  const cardLeft = rect ? Math.min(Math.max(16, rect.left + rect.width / 2 - 190), window.innerWidth - 396) : 40

  // A click beside the card ends the tour; on a page button it also goes there, as it would without the tour.
  const clickBeside = (e: React.MouseEvent): void => {
    if ((e.target as HTMLElement).closest('.tour-card')) return
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.matches('.nav button')) as HTMLElement | undefined
    void close().then(() => under?.click())
  }

  return (
    <div className="tour" onClick={clickBeside}>
      {spot ? <div className="tour-spot" style={spot} /> : <div className="tour-dim" />}
      <div className="tour-card" style={{ left: cardLeft, top: (rect?.bottom ?? 60) + 18 }}>
        <div className="label">{i + 1} of {STEPS.length} · {step.title}</div>
        <p>{step.text}</p>
        <div className="tour-nav">
          <button className="link" onClick={() => void close()}>Skip tour</button>
          <span className="row">
            {i > 0 ? <button className="btn ghost" onClick={() => setI(i - 1)}>Back</button> : null}
            {i < STEPS.length - 1 ? <button className="btn" onClick={() => setI(i + 1)}>Next</button> : <button className="btn" onClick={() => void close()}>Done</button>}
          </span>
        </div>
      </div>
    </div>
  )
}
