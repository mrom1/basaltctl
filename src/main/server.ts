import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { LogLine, PortConflict, RunRecord, ServerState } from '@shared/ipc'
import type { Profile, Settings } from '@shared/settings'
import { basaltExe } from './basalt'
import { explainExit } from './exitReasons'
import { apiKeyFileFor, buildBasaltConfig, configPathFor, serializeConfig } from './profiles'
import { killTree, lineSplitter } from './util/exec'
import { fetchHealth, isPortFree, nextFreePort, pidListeningOn, portOwner, processInfo } from './util/net'

const MAX_LINES = 5000
const MAX_RUNS = 5
const WATCHDOG_WINDOW_MS = 10 * 60_000
const WATCHDOG_MAX_RESTARTS = 3

const IDLE: ServerState = {
  status: 'stopped', profileId: null, profileName: null, port: null, apiKey: null, pid: null,
  startedAt: null, readyAt: null, loadPercent: null, exitCode: null, error: null, reason: null, conflict: null, paused: null, adjusted: null
}

export interface StartOptions {
  /** Settings to use in place of the profile's for this start (GPU handoff), and what they change, in words. */
  adjust?: { changes: Partial<Profile>; summary: string }
}

export interface ServerDeps {
  getSettings(): Settings
  onState(state: ServerState): void
  onLog(lines: LogLine[]): void
  notify(title: string, body: string): void
  /**
   * Basalt's `min-free-vram-mib` for this start (MiB), or null: a model that was unloaded for another program
   * loads again only when this much VRAM is free, instead of pushing into memory that program holds.
   */
  guardMib?(profile: Profile): number | null
}

/** Runs one Basalt server at a time: `bin\basalt.exe serve --config <profile config>`. */
export class ServerManager {
  private state: ServerState = { ...IDLE }
  private child: ChildProcess | null = null
  private exited: Promise<void> = Promise.resolve()
  private lines: LogLine[] = []
  private pendingLines: LogLine[] = []
  private logTimer: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout | null = null
  private externalPoll: NodeJS.Timeout | null = null
  private runs: RunRecord[] = []
  private run: RunRecord | null = null
  private restarts: number[] = []
  private intentionalStop = false

  constructor(private readonly deps: ServerDeps) {}

  getState(): ServerState {
    return { ...this.state }
  }

  getLog(): LogLine[] {
    return [...this.lines]
  }

  getRuns(): RunRecord[] {
    return this.runs.map((r) => ({ ...r, lines: [...r.lines] }))
  }

  isRunning(): boolean {
    return this.state.status === 'starting' || this.state.status === 'ready' || this.state.status === 'stopping'
  }

  /**
   * Starts, stops and restarts run one after another. Two starts at once (the tray and the page, GPU
   * handoff restoring a profile the user starts too) both passed the checks before the first Basalt
   * listened: two basalt.exe ran, and the first was no longer known, so nothing stopped it. A stop during
   * the checks did nothing. Now each waits for the one before.
   */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.ops.then(job, job)
    this.ops = next.catch(() => undefined)
    return next
  }
  private ops: Promise<unknown> = Promise.resolve()

  /** Starts a profile; a running server is stopped first. Problems end up in state.error. */
  start(profileId: string, reason: string | null = null, opts: StartOptions = {}): Promise<ServerState> {
    return this.serial(() => this.startNow(profileId, reason, opts))
  }

  stop(reason: string | null = null): Promise<ServerState> {
    return this.serial(() => this.stopNow(reason))
  }

  /**
   * Unloads the model and keeps the server up (GPU handoff): VRAM and most of Basalt's RAM are free within
   * seconds. Waits for running requests (Basalt answers 409 meanwhile), up to two minutes. True when unloaded.
   */
  pause(reason: string): Promise<boolean> {
    return this.serial(async () => {
      if (this.state.status !== 'ready') return false
      if (this.state.paused) return true
      for (let i = 0; i < 60; i++) {
        const r = await this.control('/unload')
        if (r === 200) {
          this.appLine(`Paused: ${reason}`)
          this.setState({ ...this.state, paused: reason })
          return true
        }
        if (r !== 409) break
        await new Promise((res) => setTimeout(res, 2000))
      }
      this.appLine(`Could not pause (${reason})`)
      return false
    })
  }

  /**
   * Loads the model again after a pause. 'busy': not enough VRAM free yet (Basalt's guard refused); 'failed':
   * another problem. Takes about as long as a start.
   */
  resume(reason: string): Promise<'loaded' | 'busy' | 'failed'> {
    return this.serial(async () => {
      if (!this.state.paused) return 'loaded'
      if (this.state.status !== 'ready') return 'failed'
      this.appLine(`Loading the model again: ${reason}`)
      const r = await this.control('/load', 300_000)
      if (r === 200) {
        this.setState({ ...this.state, paused: null })
        this.appLine('Ready')
        return 'loaded'
      }
      this.appLine(r === 503 ? 'Not loaded yet: the GPU is still in use by another program' : `Could not load the model (${r ?? 'no answer'})`)
      return r === 503 ? 'busy' : 'failed'
    })
  }

  /** A POST to one of Basalt's control routes; the HTTP status, or null when it did not answer. */
  private async control(path: string, timeoutMs = 30_000): Promise<number | null> {
    const { port, apiKey } = this.state
    if (port === null) return null
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST', body: '{}', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) }
      })
      await res.text().catch(() => '')
      return res.status
    } catch {
      return null
    }
  }

  private async startNow(profileId: string, reason: string | null, opts: StartOptions = {}): Promise<ServerState> {
    if (this.isRunning()) await this.stopNow(reason ?? 'switching profile')
    this.stopExternalPoll()

    const settings = this.deps.getSettings()
    const saved = settings.profiles.find((p) => p.id === profileId)
    const profile = saved && opts.adjust ? { ...saved, ...opts.adjust.changes } : saved

    // Every attempt is a run with its own console from here on, so a start that fails before Basalt
    // runs (port taken, file missing) says why in the console and under previous runs too.
    this.lines = []
    this.run = { id: randomUUID(), profileName: profile?.name ?? 'unknown profile', startedAt: Date.now(), endedAt: null, exitCode: null, error: null, lines: [] }
    this.runs = [this.run, ...this.runs].slice(0, MAX_RUNS)
    const adjusted = opts.adjust?.summary ?? null
    this.setState({ ...IDLE, status: 'starting', profileId, profileName: profile?.name ?? null, port: profile?.port ?? null, startedAt: Date.now(), reason, adjusted })
    if (profile) this.appLine(`Checking before starting "${profile.name}" on port ${profile.port}${adjusted ? `, adjusted: ${adjusted}` : ''}`)

    const fail = (error: string, conflict: PortConflict | null = null): ServerState => {
      this.appLine(`Could not start: ${error}`)
      if (this.run) {
        this.run.endedAt = Date.now()
        this.run.error = error
      }
      this.setState({ ...IDLE, status: 'failed', profileId, profileName: profile?.name ?? null, port: profile?.port ?? null, error, reason, conflict })
      this.startExternalPoll()
      return this.getState()
    }

    if (!profile) return fail('That profile no longer exists.')
    if (!settings.basaltDir) return fail('Choose the Basalt folder in Settings first.')
    const exe = basaltExe(settings.basaltDir)
    try {
      await access(exe)
    } catch {
      return fail(`No bin\\basalt.exe in ${settings.basaltDir}.`)
    }
    try {
      await access(profile.model)
    } catch {
      return fail(`The model file does not exist: ${profile.model}`)
    }

    const apiKey = profile.lan ? settings.lanKey : null
    if (profile.lan && !apiKey) return fail('Network access needs an API key: create one in Settings.')

    const host = profile.lan ? '0.0.0.0' : '127.0.0.1'
    const other = await fetchHealth(profile.port, apiKey)
    if (other || !(await isPortFree(profile.port, host))) {
      const owner = await portOwner(profile.port)
      const freePort = await nextFreePort(profile.port, host)
      const by = owner.program ? `${owner.program} (pid ${owner.pid}${owner.parent ? `, started by ${owner.parent}` : ''})` : 'another program'
      const way = freePort ? ` Stop that program, or use port ${freePort} instead.` : ' Stop that program, or pick another port in the profile.'
      const error = other
        ? `Port ${profile.port} already serves a Basalt started outside basaltctl (${other.model ?? 'unknown model'}, ${by}). Stop it first${freePort ? `, or use port ${freePort} instead` : ''}.`
        : `Port ${profile.port} is in use by ${by}.${way}`
      return fail(error, { port: profile.port, ...owner, basalt: !!other, freePort })
    }

    // The reload guard, unless the user set one in the profile's extra flags.
    const guard = 'min-free-vram-mib' in profile.extra ? null : (this.deps.guardMib?.(profile) ?? null)
    const forConfig = guard ? { ...profile, extra: { ...profile.extra, 'min-free-vram-mib': guard } } : profile
    const args = await this.writeConfig(settings.basaltDir, forConfig, apiKey)
    this.intentionalStop = false

    this.appLine(`Starting "${profile.name}" on port ${profile.port}: basalt.exe ${args.join(' ')}`)

    const child = spawn(exe, args, {
      cwd: settings.basaltDir,
      windowsHide: true,
      // Basalt's Python server prints "×" and other non-ASCII text; force UTF-8 on the pipe.
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    })
    this.child = child
    this.setState({
      ...IDLE, status: 'starting', profileId, profileName: profile.name, port: profile.port, apiKey,
      pid: child.pid ?? null, startedAt: Date.now(), reason, adjusted
    })

    child.stdout?.on('data', lineSplitter((t) => this.pushLine(t, 'out')))
    child.stderr?.on('data', lineSplitter((t) => this.pushLine(t, 'err')))
    let startFailed = false
    this.exited = new Promise((resolve) => {
      child.on('error', (error) => {
        this.appLine(`Could not start basalt.exe: ${error.message}`)
        // A spawn that never got a pid (ENOENT and the like) never exits either: end the start here,
        // or the state stays 'starting' for good and a Stop walks into 'stopping'.
        if (!child.pid) {
          startFailed = true
          this.onSpawnError(error.message, profile)
          resolve()
        }
      })
      child.on('exit', (code) => {
        if (!startFailed) this.onExit(code, profile)
        resolve()
      })
    })

    this.poll = setInterval(() => void this.checkHealth(), 1000)
    return this.getState()
  }

  private async stopNow(reason: string | null): Promise<ServerState> {
    if (!this.child || !this.isRunning()) return this.getState()
    this.intentionalStop = true
    this.setState({ ...this.state, status: 'stopping', reason })
    this.appLine(reason ? `Stopping: ${reason}` : 'Stopping')
    await killTree(this.child.pid)
    await Promise.race([this.exited, new Promise((r) => setTimeout(r, 10_000))])
    return this.getState()
  }

  /**
   * Stops a Basalt this app did not start (left running by a crash of basaltctl, or started by
   * hand): the process listening on the port is Basalt's Python server; its parent is
   * `basalt.exe serve`, which also owns the engine. Only basalt.exe and python.exe are ended.
   */
  stopExternal(): Promise<ServerState> {
    return this.serial(() => this.stopExternalNow())
  }

  private async stopExternalNow(): Promise<ServerState> {
    const { status, port } = this.state
    if (status !== 'external' || port === null) return this.getState()
    const listener = await pidListeningOn(port)
    if (!listener) throw new Error(`Nothing listens on port ${port} any more.`)
    let root = await processInfo(listener)
    if (!root || !/^(python|basalt)\.exe$/i.test(root.name)) {
      throw new Error(`Port ${port} belongs to ${root?.name ?? `process ${listener}`}, not to Basalt; not stopping it.`)
    }
    for (let i = 0; i < 3; i++) {
      const parent = await processInfo(root.parentPid)
      if (!parent || !/^basalt\.exe$/i.test(parent.name)) break
      root = parent
    }
    await killTree(root.pid)
    this.setState({ ...IDLE, reason: 'stopped the Basalt started outside basaltctl' })
    return this.getState()
  }

  async restart(): Promise<ServerState> {
    const id = this.state.profileId
    if (!id) return this.getState()
    return this.start(id, 'restart')
  }

  /**
   * Watches the profiles' ports for a Basalt this app did not start (another basaltctl window runs any of
   * them, not only the active one). All are asked at once; the active profile's port wins a tie.
   */
  startExternalPoll(): void {
    this.stopExternalPoll()
    const tick = async (): Promise<void> => {
      if (this.isRunning()) return
      const settings = this.deps.getSettings()
      const active = settings.profiles.find((p) => p.id === settings.activeProfileId) ?? settings.profiles[0]
      const ports = [...new Set([active?.port ?? 8090, ...settings.profiles.map((p) => p.port)])]
      const answers = await Promise.all(ports.map(async (port) => {
        // A Basalt open to the network wants the key: send it where a profile on that port has network access on.
        const key = settings.profiles.some((p) => p.port === port && p.lan) ? settings.lanKey : null
        return { port, key, health: await fetchHealth(port, key) }
      }))
      const found = answers.find((a) => a.health)
      if (this.isRunning()) return
      if (found?.health && (this.state.status !== 'external' || this.state.port !== found.port)) {
        const { port, key, health } = found
        // A start that just failed because of this Basalt keeps saying so.
        const failedHere = this.state.status === 'failed' && this.state.conflict?.port === port
        this.setState({
          ...IDLE, status: 'external', port, apiKey: key, profileName: health.model ?? null, readyAt: health.loaded ? Date.now() : null,
          error: failedHere ? this.state.error : null, conflict: failedHere ? this.state.conflict : null
        })
      } else if (!found && this.state.status === 'external') {
        this.setState({ ...IDLE })
      }
    }
    void tick()
    this.externalPoll = setInterval(() => void tick(), 5000)
  }

  stopExternalPoll(): void {
    if (this.externalPoll) clearInterval(this.externalPoll)
    this.externalPoll = null
  }

  async dispose(): Promise<void> {
    this.stopExternalPoll()
    await this.stop('basaltctl is closing')
  }

  private async writeConfig(basaltDir: string, profile: Profile, apiKey: string | null): Promise<string[]> {
    const path = configPathFor(basaltDir, profile.id)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, serializeConfig(buildBasaltConfig(profile)), 'utf8')
    const args = ['serve', '--config', path]
    if (apiKey) {
      // From a file, so the key stays out of the process list.
      const keyFile = apiKeyFileFor(basaltDir, profile.id)
      await writeFile(keyFile, `${apiKey}\n`, 'utf8')
      args.push('--api-key-file', keyFile)
    }
    return args
  }

  private async checkHealth(): Promise<void> {
    const { status, port, apiKey } = this.state
    if ((status !== 'starting' && status !== 'ready') || port === null) return
    const health = await fetchHealth(port, apiKey)
    if (!health || this.state.status !== status) return
    if (status === 'starting') {
      if (health.loaded) {
        this.setState({ ...this.state, status: 'ready', readyAt: Date.now(), loadPercent: 100 })
        this.appLine('Ready')
      } else if (typeof health.percent === 'number' && health.percent !== this.state.loadPercent) {
        this.setState({ ...this.state, loadPercent: health.percent })
      }
    }
  }

  /** basalt.exe could not be started at all: the same end state as an exit, without an exit code. */
  private onSpawnError(message: string, profile: Profile): void {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    this.child = null
    const error = `Could not start basalt.exe: ${message}`
    if (this.run) {
      this.run.endedAt = Date.now()
      this.run.error = error
    }
    this.setState({ ...IDLE, status: 'failed', profileId: profile.id, profileName: profile.name, port: profile.port, error, reason: this.state.reason })
    this.deps.notify('Basalt could not start', error)
    this.startExternalPoll()
  }

  private onExit(code: number | null, profile: Profile): void {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    this.child = null
    const wasReady = this.state.status === 'ready'
    const intentional = this.intentionalStop

    if (this.run) {
      this.run.endedAt = Date.now()
      this.run.exitCode = code
    }

    if (intentional) {
      this.appLine('Stopped')
      this.setState({ ...IDLE, profileId: profile.id, profileName: profile.name, reason: this.state.reason })
      this.startExternalPoll()
      return
    }

    const error = explainExit(code, this.lines, wasReady)
    if (this.run) this.run.error = error
    this.appLine(error)
    this.setState({ ...this.state, status: 'failed', pid: null, exitCode: code, error })

    if (wasReady && this.deps.getSettings().app.watchdog) {
      const now = Date.now()
      this.restarts = this.restarts.filter((t) => now - t < WATCHDOG_WINDOW_MS)
      if (this.restarts.length < WATCHDOG_MAX_RESTARTS) {
        this.restarts.push(now)
        this.deps.notify('Basalt stopped unexpectedly', `${error} Restarting "${profile.name}".`)
        setTimeout(() => {
          if (this.state.status === 'failed') void this.start(profile.id, 'watchdog restart after a crash')
        }, 3000)
        return
      }
      this.deps.notify('Basalt keeps crashing', `${error} The watchdog gave up after ${WATCHDOG_MAX_RESTARTS} restarts in 10 minutes.`)
    } else {
      this.deps.notify(wasReady ? 'Basalt stopped unexpectedly' : 'Basalt could not start', error)
    }
    this.startExternalPoll()
  }

  private appLine(text: string): void {
    this.pushLine(text, 'app')
  }

  private pushLine(text: string, stream: LogLine['stream']): void {
    const line: LogLine = { t: Date.now(), text, stream }
    this.lines.push(line)
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES)
    if (this.run) {
      this.run.lines.push(line)
      if (this.run.lines.length > MAX_LINES) this.run.lines.splice(0, this.run.lines.length - MAX_LINES)
    }
    this.pendingLines.push(line)
    this.logTimer ??= setTimeout(() => {
      this.logTimer = null
      const batch = this.pendingLines
      this.pendingLines = []
      this.deps.onLog(batch)
    }, 100)
  }

  private setState(next: ServerState): void {
    this.state = next
    this.deps.onState(this.getState())
  }
}
