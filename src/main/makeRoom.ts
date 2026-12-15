import { HANDOFF } from '@shared/branding'
import { planHandoff, stillShort, type Snapshot } from '@shared/handoff'
import type { MakeRoomState } from '@shared/ipc'
import type { Settings } from '@shared/settings'
import type { ServerManager } from './server'
import { run } from './util/exec'

/** Image names of running processes, lowercased; null when they could not be listed. */
export async function listProcesses(): Promise<Set<string> | null> {
  const r = await run('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs: 15_000 })
  return r.code === 0 ? parseTasklist(r.stdout) : null
}

type ServerControl = Pick<ServerManager, 'getState' | 'start' | 'stop' | 'pause' | 'resume'>

/** Image names from `tasklist /FO CSV /NH` ("Editor.exe","20128",...), lowercased. */
export function parseTasklist(text: string): Set<string> {
  const names = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line.trim())
    if (m?.[1]) names.add(m[1].toLowerCase())
  }
  return names
}

/** The first listed executable that runs, matched without case and with or without ".exe". */
export function findWatched(watched: string[], running: Set<string>): string | null {
  for (const w of watched) {
    const name = w.trim().toLowerCase()
    if (!name) continue
    if (running.has(name) || running.has(`${name}.exe`)) return w.trim()
  }
  return null
}

/** VRAM of a program by its executable name, MiB; the map holds lowercased names with ".exe". */
const vramOf = (vram: Map<string, number> | null, program: string): number => {
  const n = program.toLowerCase()
  return vram?.get(n.endsWith('.exe') ? n : `${n}.exe`) ?? 0
}

export interface HandoffDeps {
  getSettings(): Settings
  server: ServerControl
  onChange(state: MakeRoomState): void
  notify(title: string, body: string): void
  /** Running executables, lowercased (tasklist); null when unreadable. */
  processes(): Promise<Set<string> | null>
  /** VRAM per program, executable name lowercased with ".exe" to MiB, without Basalt and this app; null when unreadable. */
  programVram(): Promise<Map<string, number> | null>
  /** Free VRAM on the running profile's card (null without a reading) and free RAM, MiB. */
  free(): { vramFreeMib: number | null; ramFreeMib: number }
}

type Done = 'watching' | 'adjusted' | 'paused' | 'stopped' | 'switched'

/**
 * GPU handoff (internally "make room"): when another program needs the GPU while Basalt runs (a listed one, or any
 * holding much VRAM), Basalt steps aside as little as it can: nothing while there is room; else it starts again
 * with only what is short given back (VRAM left free, lighter settings for RAM); else it pauses (the model
 * unloads, the server keeps answering). While the program runs it is checked again, and when it closes, only
 * what the handoff did is undone, and only if nobody changed Basalt meanwhile.
 */
export class MakeRoomWatcher {
  private timer: NodeJS.Timeout | null = null
  private state: MakeRoomState = { detected: null, active: false, done: null, note: null }
  /** The profile to bring back, and what the handoff left the server as. */
  private restoreProfileId: string | null = null
  private busy = false

  constructor(private readonly deps: HandoffDeps) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), 10_000)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  getState(): MakeRoomState {
    return { ...this.state }
  }

  /** One check; never two at once (listing processes and restarting Basalt take longer than the interval). */
  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await this.check()
    } finally {
      this.busy = false
    }
  }

  private async check(): Promise<void> {
    const m = this.deps.getSettings().makeRoom
    const watching = m.enabled && (m.trigger === 'vram' || m.processes.length > 0)
    if (!watching) {
      if (this.state.detected) await this.onEnded(this.state.detected)
      return
    }
    const vram = await this.deps.programVram()
    let detected: string | null = null
    if (m.trigger === 'vram') {
      if (!vram) return
      const top = [...vram].filter(([, mib]) => mib >= m.vramMib).sort((a, b) => b[1] - a[1])[0]
      // While one is handled, it stays the one until it closes or lets go of its VRAM.
      const current = this.state.detected && vramOf(vram, this.state.detected) >= m.vramMib / 2 ? this.state.detected : null
      detected = current ?? (top ? top[0] : null)
    } else {
      const running = await this.deps.processes()
      if (!running) return
      detected = findWatched(m.processes, running)
    }

    if (detected && !this.state.detected) await this.onStarted(detected, vramOf(vram, detected))
    else if (!detected && this.state.detected) await this.onEnded(this.state.detected)
    else if (detected && this.state.active) await this.recheck(detected, vramOf(vram, detected))
  }

  private snapshot(programVramMib: number): Snapshot | null {
    const f = this.deps.free()
    return f.vramFreeMib === null ? null : { vramFreeMib: f.vramFreeMib, ramFreeMib: f.ramFreeMib, programVramMib }
  }

  private async onStarted(program: string, programVramMib: number): Promise<void> {
    const settings = this.deps.getSettings()
    const m = settings.makeRoom
    const s = this.deps.server.getState()
    const running = s.status === 'ready' || s.status === 'starting'
    if (!running || !s.profileId || s.paused) {
      this.set({ detected: program, active: false, done: null, note: null })
      return
    }
    this.restoreProfileId = s.profileId
    const why = `${program} needs the GPU`

    if (m.action === 'stop') return this.doStop(program, why)
    if (m.action === 'pause') return this.doPause(program, why)
    if (m.action === 'profile') {
      if (!m.profileId || m.profileId === s.profileId) {
        this.set({ detected: program, active: false, done: null, note: null })
        return
      }
      this.deps.notify(HANDOFF, `${why}: Basalt switched to the other profile.`)
      await this.deps.server.start(m.profileId, why)
      this.set({ detected: program, active: true, done: 'switched', note: 'switched to the other profile' })
      return
    }
    await this.decide(program, programVramMib)
  }

  /** Automatic: works out what is short and does the least that helps. */
  private async decide(program: string, programVramMib: number): Promise<void> {
    const settings = this.deps.getSettings()
    const s = this.deps.server.getState()
    const profile = settings.profiles.find((p) => p.id === s.profileId)
    const snap = this.snapshot(programVramMib)
    const why = `${program} needs the GPU`
    if (!profile || !snap) return this.doPause(program, why)
    const plan = planHandoff(profile, settings.measured[profile.id] ?? null, snap)
    if (plan.kind === 'none') {
      if (this.state.done !== 'watching') this.set({ detected: program, active: true, done: 'watching', note: 'enough room, nothing changed' })
      return
    }
    if (plan.kind === 'pause') return this.doPause(program, `${why}, and ${plan.why}`)
    this.deps.notify(HANDOFF, `${why}: Basalt starts again with ${plan.summary}.`)
    this.set({ detected: program, active: true, done: 'adjusted', note: plan.summary })
    await this.deps.server.start(profile.id, why, { adjust: { changes: plan.changes, summary: plan.summary } })
  }

  /** While the program runs: room that has run out leads to the next step. */
  private async recheck(program: string, programVramMib: number): Promise<void> {
    if (this.state.done !== 'watching' && this.state.done !== 'adjusted') return
    const s = this.deps.server.getState()
    if (s.status !== 'ready' || s.profileId !== this.restoreProfileId) return
    if (this.state.done === 'watching') return this.decide(program, programVramMib)
    const snap = this.snapshot(programVramMib)
    const short = snap ? stillShort(snap) : null
    if (short) await this.doPause(program, `${program} needs the GPU, and ${short}`)
  }

  private async doPause(program: string, why: string): Promise<void> {
    if (await this.deps.server.pause(why)) {
      this.deps.notify(HANDOFF, `${why}: Basalt paused (the model is unloaded; it comes back when the program closes).`)
      this.set({ detected: program, active: true, done: 'paused', note: why })
      return
    }
    await this.doStop(program, why)
  }

  private async doStop(program: string, why: string): Promise<void> {
    this.deps.notify(HANDOFF, `${why}: Basalt stopped to free the GPU.`)
    await this.deps.server.stop(why)
    this.set({ detected: program, active: true, done: 'stopped', note: why })
  }

  private async onEnded(program: string): Promise<void> {
    const restore = this.restoreProfileId
    const done = this.state.done
    this.restoreProfileId = null
    this.set({ detected: null, active: false, done: null, note: null })
    if (!restore || !done || done === 'watching') return
    const s = this.deps.server.getState()
    const running = s.status === 'ready' || s.status === 'starting'
    const why = `${program} closed`
    // Only what the handoff left is undone; a change by someone else meanwhile stays.
    if (done === 'paused' && running && s.profileId === restore && s.paused) {
      this.deps.notify(HANDOFF, `${why}: loading the model again.`)
      await this.deps.server.resume(why)
    } else if (done === 'adjusted' && running && s.profileId === restore && s.adjusted) {
      this.deps.notify(HANDOFF, `${why}: Basalt starts again with your profile's settings.`)
      await this.deps.server.start(restore, why)
    } else if (done === 'stopped' && !running) {
      this.deps.notify(HANDOFF, `${why}: starting your profile again.`)
      await this.deps.server.start(restore, why)
    } else if (done === 'switched' && running && s.profileId === this.deps.getSettings().makeRoom.profileId) {
      this.deps.notify(HANDOFF, `${why}: starting your profile again.`)
      await this.deps.server.start(restore, why)
    }
  }

  private set(state: MakeRoomState): void {
    this.state = state
    this.deps.onChange(this.getState())
  }
}
