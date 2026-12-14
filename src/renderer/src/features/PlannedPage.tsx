import type { PageId } from '../components/TitleBar'

// What each page will hold, from PLAN.md's milestones, until the page is built.
const PLANNED: Record<Exclude<PageId, 'settings'>, { title: string; milestone: string; text: string }> = {
  server: {
    title: 'Server',
    milestone: 'M2',
    text: "Start, stop and restart Basalt with a profile, the startup log when a start fails, and Basalt's own console page embedded here once it runs."
  },
  profiles: {
    title: 'Profiles',
    milestone: 'M1',
    text: 'Named configurations per model and use, such as gaming and full speed: context, KV format, slots, VRAM reserve, n-gram table on SSD or in RAM, vision, port.'
  },
  updates: {
    title: 'Updates',
    milestone: 'M4',
    text: 'New Basalt releases with their changelog, a one-click update that keeps .venv, configs and models, and a rollback to the previous version.'
  },
  energy: {
    title: 'Energy',
    milestone: 'M5',
    text: 'GPU power sampled while Basalt runs, kWh and cost per day and month at your price, energy per million tokens, and what the same tokens would cost at API prices.'
  },
  clients: {
    title: 'Clients',
    milestone: 'M6',
    text: 'Ready-to-copy settings for Claude Code, Hermes, Pi and Open WebUI, and a button that sends one test request.'
  }
}

export function PlannedPage({ page }: { page: Exclude<PageId, 'settings'> }): React.JSX.Element {
  const p = PLANNED[page]
  return (
    <section className="section">
      <h2 className="label">
        {p.title} <span className="muted">· planned, {p.milestone}</span>
      </h2>
      <p className="lede">{p.text}</p>
    </section>
  )
}
