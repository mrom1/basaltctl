import { useSyncExternalStore } from 'react'
import type { AppUpdateCheck, CheckResult, DiagStatus, GpuSample, LogLine, MakeRoomState, PowerAlert, ServerState, TaskProgress, UpdateCheck } from '@shared/ipc'
import type { Settings } from '@shared/settings'

const MAX_LOG = 5000
const POWER_HISTORY = 120

export interface AppState {
  settings: Settings | null
  server: ServerState | null
  log: LogLine[]
  gpu: GpuSample[]
  /** Recent total GPU power readings, oldest first, for the sparkline. */
  power: number[]
  tasks: Record<string, TaskProgress>
  /** Lines of the running task's output, per task. */
  taskLines: Record<string, string[]>
  makeRoom: MakeRoomState
  /** The setup or the tour covers the window; the embedded Basalt page (a native view above all HTML) hides. */
  overlay: boolean
  /** The latest basaltctl update check (the automatic one after start, or the user's). */
  appUpdate: AppUpdateCheck | null
  /** The latest check for new Basalt releases (the automatic one, or Settings → Updates). */
  basaltUpdate: UpdateCheck | null
  /** The active profile's latest startup checks (run in the background, and by Settings → Checks). */
  checks: CheckResult[] | null
  diag: DiagStatus | null
  /** The power watchdog's warnings: a card over the limit set in basaltctl, or the limit no longer in place. */
  powerAlerts: PowerAlert[]
}

let state: AppState = {
  settings: null, server: null, log: [], gpu: [], power: [], tasks: {}, taskLines: {}, makeRoom: { detected: null, active: false, done: null, note: null },
  overlay: false, appUpdate: null, basaltUpdate: null, checks: null, diag: null, powerAlerts: []
}
const listeners = new Set<() => void>()

function set(patch: Partial<AppState>): void {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => select(state)
  )
}

const NO_LINES: string[] = []

/** A task's output lines. Selectors must return stable values: a fresh `[]` per read makes
 *  useSyncExternalStore re-render forever (React error #185). */
export function useTaskLines(task: string): string[] {
  return useApp((s) => s.taskLines[task] ?? NO_LINES)
}

export function getApp(): AppState {
  return state
}

export function setAppUpdate(appUpdate: AppUpdateCheck): void {
  set({ appUpdate })
}

export function setBasaltUpdate(basaltUpdate: UpdateCheck): void {
  set({ basaltUpdate })
}

/** The newest Basalt release when it is newer than the one installed (the check's own reading of it), else null. */
export function basaltNewer(u: UpdateCheck | null, installedVersion: string | null): string | null {
  if (!u?.newer.length || !installedVersion || u.installed !== installedVersion.replace(/^v/i, '')) return null
  return u.newer[0]?.version ?? null
}

export function setChecks(checks: CheckResult[]): void {
  set({ checks })
}

/** The worst status of the active profile's last checks: 'fail', 'warn' or null. */
export function checksMark(checks: CheckResult[] | null): 'fail' | 'warn' | null {
  if (checks?.some((c) => c.status === 'fail')) return 'fail'
  if (checks?.some((c) => c.status === 'warn')) return 'warn'
  return null
}

/**
 * The dots of the Settings page: one per side-menu entry (Checks, Updates), and the most urgent of them for
 * the Settings tab in the title bar (a failed check, then a warning, then a new version).
 */
export function useSettingsMarks(installedVersion: string | null): { checks: 'fail' | 'warn' | null; updates: boolean; page: 'fail' | 'warn' | 'update' | null } {
  const checks = checksMark(useApp((s) => s.checks))
  const appNewer = useApp((s) => !!s.appUpdate?.newer)
  const updates = appNewer || basaltNewer(useApp((s) => s.basaltUpdate), installedVersion) !== null
  return { checks, updates, page: checks ?? (updates ? 'update' : null) }
}

export function setOverlay(overlay: boolean): void {
  if (state.overlay !== overlay) set({ overlay })
}

export function setSettings(settings: Settings): void {
  set({ settings })
}

/** Clears a finished task's progress so its page can start fresh. */
export function clearTask(task: string): void {
  const tasks = { ...state.tasks }
  delete tasks[task]
  set({ tasks, taskLines: { ...state.taskLines, [task]: [] } })
}

let started = false
export async function startStore(): Promise<void> {
  if (started) return
  started = true
  const api = window.api
  api.onSettings((settings) => set({ settings }))
  api.onServerState((server) => {
    // A new run starts a new log.
    const fresh = server.status === 'starting' && state.server?.status !== 'starting'
    set({ server, log: fresh ? [] : state.log })
  })
  api.onServerLog((lines) => {
    const log = state.log.concat(lines)
    set({ log: log.length > MAX_LOG ? log.slice(-MAX_LOG) : log })
  })
  api.onGpuSample((gpu) => {
    const total = gpu.reduce((s, g) => s + (g.powerW ?? 0), 0)
    set({ gpu, power: [...state.power, total].slice(-POWER_HISTORY) })
  })
  api.onTask((p) => {
    const lines = state.taskLines[p.task] ?? []
    const next = p.done ? lines : [...lines, p.message].slice(-400)
    set({ tasks: { ...state.tasks, [p.task]: p }, taskLines: { ...state.taskLines, [p.task]: next } })
  })
  api.onMakeRoom((makeRoom) => set({ makeRoom }))
  api.onAppUpdate((appUpdate) => set({ appUpdate }))
  api.onBasaltUpdate((basaltUpdate) => set({ basaltUpdate }))
  api.onDiag((diag) => set({ diag }))
  api.onPowerAlerts((powerAlerts) => set({ powerAlerts }))

  const [settings, server, log, makeRoom, diag, powerAlerts] = await Promise.all([api.getSettings(), api.serverState(), api.serverLog(), api.makeRoomState(), api.diagStatus(), api.powerAlerts()])
  set({ settings, server, log, makeRoom, diag, powerAlerts })
}
