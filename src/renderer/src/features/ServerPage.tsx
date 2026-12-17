import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { GpuProcess, RunRecord, ServerState } from '@shared/ipc'
import { Button, errorText, Select, Tabs } from '../components/ui'
import { Sparkline } from '../components/Sparkline'
import { useApp } from '../store'

type Tab = 'page' | 'log' | 'runs' | 'vram'

export const STATUS_TEXT: Record<ServerState['status'], string> = {
  stopped: 'Stopped', starting: 'Starting', ready: 'Running', stopping: 'Stopping', failed: 'Failed', external: 'Running outside basaltctl'
}

export function ServerPage({ onNavigate }: { onNavigate: (to: 'profiles' | 'settings:checks') => void }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const server = useApp((s) => s.server)
  const [tab, setTab] = useState<Tab>('page')
  const [selected, setSelected] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const profiles = settings?.profiles ?? []
  const profileId = selected ?? settings?.activeProfileId ?? profiles[0]?.id ?? null
  const running = server?.status === 'starting' || server?.status === 'ready' || server?.status === 'stopping'
  const showsPage = server?.status === 'ready' || server?.status === 'external'

  // A failed start is easiest to understand from its log.
  const lastStatus = useRef(server?.status)
  useEffect(() => {
    if (server?.status === 'failed' && lastStatus.current !== 'failed') setTab('log')
    if (server?.status === 'ready' && lastStatus.current !== 'ready') setTab('page')
    lastStatus.current = server?.status
  }, [server?.status])

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    setActionError(null)
    try {
      await fn()
    } catch (e) {
      setActionError(errorText(e))
    }
  }

  if (!settings || !server) return <div />

  return (
    <div className="server-page">
      <div className="server-head">
        <StatusBlock server={server} selected={profiles.find((p) => p.id === profileId)?.name ?? null} />
        <div className="server-controls">
          {profiles.length ? (
            <Select
              value={profileId ?? ''}
              options={profiles.map((p) => ({ value: p.id, label: p.name }))}
              onChange={(v) => setSelected(v)}
            />
          ) : (
            <Button kind="ghost" onClick={() => onNavigate('profiles')}>Create a profile</Button>
          )}
          {server.status === 'external' ? (
            <Button onClick={() => act(() => window.api.serverStopExternal())} title="Ends the basalt.exe that listens on this port">Stop it</Button>
          ) : running && server.profileId === profileId ? (
            <>
              <Button kind="ghost" onClick={() => act(() => window.api.serverRestart())} disabled={server.status === 'stopping'}>Restart</Button>
              <Button onClick={() => act(() => window.api.serverStop())} disabled={server.status === 'stopping'}>Stop</Button>
            </>
          ) : (
            <Button onClick={() => (profileId ? act(() => window.api.serverStart(profileId)) : undefined)} disabled={!profileId || server.status === 'stopping'}>
              {running ? 'Switch to this profile' : 'Start'}
            </Button>
          )}
          <Button kind="ghost" onClick={() => onNavigate('settings:checks')}>Checks</Button>
        </div>
      </div>

      <GpuStrip />

      {(server.status === 'failed' || server.status === 'external') && server.error ? (
        <div className="banner err">
          {server.error}
          {server.conflict?.freePort ? (() => {
            const port = server.conflict.freePort
            const profile = profiles.find((p) => p.id === server.profileId) ?? profiles.find((p) => p.id === profileId)
            return profile ? (
              <div className="row" style={{ marginTop: 10 }}>
                <Button onClick={() => act(async () => {
                  await window.api.saveProfile({ ...profile, port })
                  await window.api.serverStart(profile.id)
                })}>Use port {port} and start</Button>
                <span className="muted small">Saves port {port} in "{profile.name}". Clients then need the new address (see Clients).</span>
              </div>
            ) : null
          })() : null}
        </div>
      ) : null}
      {actionError ? <div className="banner err">{actionError}</div> : null}
      {server.reason && (server.status === 'stopped' || server.status === 'starting') ? <div className="banner">{server.status === 'stopped' ? 'Stopped' : 'Starting'}: {server.reason}</div> : null}
      {server.paused && server.status === 'ready' ? (
        <div className="banner">
          Paused: {server.paused}. The model is unloaded and loads again when that program closes; the server keeps answering meanwhile.
          <div className="row" style={{ marginTop: 10 }}>
            <Button kind="ghost" onClick={() => act(async () => {
              const r = await window.api.serverResume()
              if (r === 'busy') throw new Error('Not loaded: the GPU is still in use by another program. It loads when there is room.')
              if (r === 'failed') throw new Error('The model could not be loaded; see the console log.')
            })}>Load now</Button>
          </div>
        </div>
      ) : null}
      {server.adjusted && (server.status === 'ready' || server.status === 'starting') ? (
        <div className="banner">Running with {server.adjusted}, while {server.reason?.replace(/ needs the GPU$/, '') ?? 'another program'} needs the GPU. The profile's own settings come back when it closes.</div>
      ) : null}

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'page', label: 'Basalt page' },
          { id: 'log', label: 'Console log' },
          { id: 'runs', label: 'Previous runs' },
          { id: 'vram', label: 'VRAM by program' }
        ]}
      />

      {tab === 'page' ? <PageView visible={showsPage} server={server} /> : null}
      {tab === 'log' ? <LogView /> : null}
      {tab === 'runs' ? <RunsView /> : null}
      {tab === 'vram' ? <VramView /> : null}
    </div>
  )
}

function StatusBlock({ server, selected }: { server: ServerState; selected: string | null }): React.JSX.Element {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const since = server.readyAt ?? server.startedAt
  const elapsed = since ? Math.max(0, Math.floor((now - since) / 1000)) : null
  const fmt = (s: number): string => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`)
  return (
    <div className="status-block">
      <span className={`dot ${server.status}`} />
      <div>
        <div className="status-title">
          {server.paused && server.status === 'ready' ? 'Paused' : STATUS_TEXT[server.status]}
          {server.status === 'starting' && server.loadPercent !== null ? <span className="muted"> · loading {Math.round(server.loadPercent)}%</span> : null}
        </div>
        <div className="status-sub mono">
          {server.profileName ?? (selected ? `${selected} · ready to start` : 'no profile yet')}
          {server.port ? ` · 127.0.0.1:${server.port}` : ''}
          {elapsed !== null && (server.status === 'ready' || server.status === 'starting') ? ` · ${server.status === 'ready' ? 'up' : 'starting for'} ${fmt(elapsed)}` : ''}
          {server.pid ? ` · pid ${server.pid}` : ''}
        </div>
      </div>
    </div>
  )
}

function GpuStrip(): React.JSX.Element | null {
  const gpu = useApp((s) => s.gpu)
  const power = useApp((s) => s.power)
  const card = gpu[0]
  if (!card) return <div className="gpu-strip muted mono">No GPU readings (nvidia-smi not found)</div>
  const used = card.memUsedMib / 1024
  const total = card.memTotalMib / 1024
  return (
    <div className="gpu-strip">
      <div className="metric">
        <span className="label">Power</span>
        <span className="metric-value">{card.powerW === null ? '–' : Math.round(card.powerW)}<span className="unit">W</span></span>
      </div>
      <div className="metric spark">
        <Sparkline values={power} />
      </div>
      <div className="metric grow">
        <span className="label">VRAM <span className="muted">{card.name}</span></span>
        <div className="bar"><div className="bar-fill" style={{ width: `${(used / total) * 100}%` }} /></div>
        <span className="mono small">{used.toFixed(1)} / {total.toFixed(1)} GiB</span>
      </div>
      <div className="metric">
        <span className="label">Load</span>
        <span className="metric-value">{card.utilPct ?? '–'}<span className="unit">%</span></span>
      </div>
      <div className="metric">
        <span className="label">Temp</span>
        <span className="metric-value">{card.tempC ?? '–'}<span className="unit">°C</span></span>
      </div>
    </div>
  )
}

/** The area Basalt's page is drawn over: the main process places a native view on these bounds. */
function PageView({ visible: running, server }: { visible: boolean; server: ServerState }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // The native view would cover the setup and the tour, which are HTML.
  const overlay = useApp((s) => s.overlay)
  const visible = running && !overlay

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const send = (): void => {
      const r = el.getBoundingClientRect()
      window.api.setViewBounds({ visible, x: r.left, y: r.top, width: r.width, height: r.height })
    }
    send()
    const ro = new ResizeObserver(send)
    ro.observe(el)
    window.addEventListener('resize', send)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', send)
      window.api.setViewBounds({ visible: false, x: 0, y: 0, width: 0, height: 0 })
    }
  }, [visible])

  return (
    <div ref={ref} className="page-view">
      {!running ? (
        <div className="empty">
          {server.status === 'starting'
            ? `Loading the model${server.loadPercent !== null ? ` · ${Math.round(server.loadPercent)}%` : ''}. Basalt's page appears here when it is ready.`
            : "Basalt's own page (console, slots, hardware, logs, chat) appears here while the server runs."}
        </div>
      ) : null}
    </div>
  )
}

function LogView(): React.JSX.Element {
  const log = useApp((s) => s.log)
  const ref = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(true)
  useEffect(() => {
    if (follow && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [log, follow])
  return (
    <div className="log-wrap">
      <div className="log-tools">
        <span className="muted small mono">{log.length} lines</span>
        <Button kind="ghost" onClick={() => window.api.copy(log.map((l) => l.text).join('\n'))}>Copy log</Button>
      </div>
      <div
        ref={ref}
        className="log"
        onScroll={(e) => {
          const el = e.currentTarget
          setFollow(el.scrollTop + el.clientHeight >= el.scrollHeight - 20)
        }}
      >
        {log.length === 0 ? <div className="muted">Nothing yet. Start a profile to see Basalt's console output.</div> : null}
        {log.map((l, i) => (
          <div key={i} className={`log-line ${l.stream}`}>
            <span className="log-time">{new Date(l.t).toLocaleTimeString()}</span>
            <span>{l.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function RunsView(): React.JSX.Element {
  const [runs, setRuns] = useState<RunRecord[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const server = useApp((s) => s.server)
  useEffect(() => {
    void window.api.serverRuns().then(setRuns)
  }, [server?.status])
  if (!runs.length) return <div className="empty">No runs since basaltctl started.</div>
  return (
    <div className="runs">
      {runs.map((r) => (
        <div key={r.id} className="run">
          <button className="run-head" onClick={() => setOpen(open === r.id ? null : r.id)}>
            <span className={`dot ${r.endedAt === null ? 'ready' : r.error ? 'failed' : 'stopped'}`} />
            <span>{r.profileName}</span>
            <span className="muted mono small">
              {new Date(r.startedAt).toLocaleString()}
              {r.endedAt ? ` → ${new Date(r.endedAt).toLocaleTimeString()}` : ' · running'}
              {r.exitCode !== null ? ` · exit ${r.exitCode}` : ''}
            </span>
          </button>
          {r.error ? <div className="note err">{r.error}</div> : null}
          {open === r.id ? (
            <div className="log short">
              {r.lines.map((l, i) => (
                <div key={i} className={`log-line ${l.stream}`}>
                  <span className="log-time">{new Date(l.t).toLocaleTimeString()}</span>
                  <span>{l.text}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function VramView(): React.JSX.Element {
  const [list, setList] = useState<GpuProcess[] | null>(null)
  const gpu = useApp((s) => s.gpu)
  useEffect(() => {
    let live = true
    const load = (): void => void window.api.gpuProcesses().then((l) => live && setList(l))
    load()
    const t = setInterval(load, 5000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  const total = gpu[0]?.memTotalMib ?? null
  if (!list) return <div className="empty">Reading Windows' GPU counters…</div>
  const max = Math.max(1, ...list.map((p) => p.dedicatedMib))
  return (
    <div>
      <p className="lede">Dedicated GPU memory per program, from Windows' performance counters, every 5 seconds. Basalt runs as basalt.exe and its engine.</p>
      <table className="table">
        <thead>
          <tr><th>Program</th><th>PID</th><th className="num">VRAM</th><th /></tr>
        </thead>
        <tbody>
          {list.map((p) => (
            <tr key={p.pid}>
              <td className={/basalt/i.test(p.name) ? 'accent' : ''}>{p.name}</td>
              <td className="mono muted">{p.pid}</td>
              <td className="num mono">{(p.dedicatedMib / 1024).toFixed(2)} GiB</td>
              <td className="bar-cell"><div className="bar"><div className="bar-fill" style={{ width: `${(p.dedicatedMib / (total ?? max)) * 100}%` }} /></div></td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length ? <div className="empty">No readings: the counters may be named differently on a non-English Windows.</div> : null}
    </div>
  )
}
