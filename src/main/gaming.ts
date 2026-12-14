import type { GamingState } from '@shared/ipc'
import type { Settings } from '@shared/settings'
import type { ServerManager } from './server'
import { run } from './util/exec'

/** Image names of running processes, lowercased; null when they could not be listed. */
export async function listProcesses(): Promise<Set<string> | null> {
  const r = await run('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs: 15_000 })
  return r.code === 0 ? parseTasklist(r.stdout) : null
}

type ServerControl = Pick<ServerManager, 'getState' | 'start' | 'stop'>

/** Image names from `tasklist /FO CSV /NH` ("Wow.exe","20128",...), lowercased. */
export function parseTasklist(text: string): Set<string> {
  const names = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line.trim())
    if (m?.[1]) names.add(m[1].toLowerCase())
  }
  return names
}

/** The first watched executable that runs, matched without case and with or without ".exe". */
export function findWatched(watched: string[], running: Set<string>): string | null {
  for (const w of watched) {
    const name = w.trim().toLowerCase()
    if (!name) continue
    if (running.has(name) || running.has(`${name}.exe`)) return w.trim()
  }
  return null
}

/**
 * Gaming mode: when a watched game starts while Basalt runs, stop Basalt or switch it to the
 * gaming profile; when the game exits, bring back the profile that ran before.
 */
export class GamingWatcher {
  private timer: NodeJS.Timeout | null = null
  private state: GamingState = { detected: null, active: false }
  private restoreProfileId: string | null = null

  constructor(
    private readonly getSettings: () => Settings,
    private readonly server: ServerControl,
    private readonly onChange: (state: GamingState) => void,
    private readonly notify: (title: string, body: string) => void,
    private readonly processes: () => Promise<Set<string> | null> = listProcesses
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), 10_000)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  getState(): GamingState {
    return { ...this.state }
  }

  /** One check; public so tests can step it. */
  async tick(): Promise<void> {
    const g = this.getSettings().gaming
    if (!g.enabled || g.processes.length === 0) {
      if (this.state.detected || this.state.active) this.set({ detected: null, active: false })
      return
    }
    const running = await this.processes()
    if (!running) return
    const detected = findWatched(g.processes, running)

    if (detected && !this.state.detected) await this.onGameStarted(detected)
    else if (!detected && this.state.detected) await this.onGameEnded(this.state.detected)
    else if (detected !== this.state.detected) this.set({ ...this.state, detected })
  }

  private async onGameStarted(game: string): Promise<void> {
    const g = this.getSettings().gaming
    const s = this.server.getState()
    const running = s.status === 'ready' || s.status === 'starting'
    if (!running || !s.profileId) {
      this.set({ detected: game, active: false })
      return
    }
    this.restoreProfileId = s.profileId
    if (g.action === 'profile' && g.gamingProfileId && g.gamingProfileId !== s.profileId) {
      this.notify('Gaming mode', `${game} started: switching Basalt to the gaming profile.`)
      await this.server.start(g.gamingProfileId, `gaming mode: ${game} started`)
    } else if (g.action === 'stop') {
      this.notify('Gaming mode', `${game} started: Basalt stopped to free the GPU.`)
      await this.server.stop(`gaming mode: ${game} started`)
    }
    this.set({ detected: game, active: true })
  }

  private async onGameEnded(game: string): Promise<void> {
    const restore = this.restoreProfileId
    const wasActive = this.state.active
    this.restoreProfileId = null
    this.set({ detected: null, active: false })
    if (wasActive && restore) {
      this.notify('Gaming mode', `${game} closed: starting your profile again.`)
      await this.server.start(restore, `gaming mode: ${game} closed`)
    }
  }

  private set(state: GamingState): void {
    this.state = state
    this.onChange(this.getState())
  }
}
