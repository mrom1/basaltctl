import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { redactText, redactValue, type RedactContext } from './redact'

// The app's log. Every event goes, filtered, into a local file (logs\basaltctl.log, a few MB, rotated);
// with diagnostics on, also to the sink that sends it. Events have a small fixed set of fields, so a log
// store with a field limit (Axiom: 256 per dataset, shared by all apps) never fills up; details go into
// `data` as one JSON string.

export type Level = 'debug' | 'info' | 'warn' | 'error'

export interface DiagEvent {
  _time: string
  app: string
  version: string
  /** Random per install (not tied to hardware); new after a reinstall. */
  install: string
  /** Random per app start. */
  session: string
  level: Level
  /** Dotted name, e.g. server.exit, download.failed; see docs/diagnostics.md. */
  event: string
  msg: string
  /** JSON of the details, when there are any. */
  data?: string
  /** Times this event happened in a row (repeats are counted, not sent one by one). */
  count?: number
  /** The diagnostics code's name; set when sending. */
  tester?: string
}

export interface LoggerOptions {
  dir: string
  app: string
  version: string
  install: string
  session: string
  redact: () => RedactContext
  now?: () => number
  /** Bytes per file before it rotates; two older files are kept. */
  maxBytes?: number
}

const REPEAT_WINDOW_MS = 60_000
const FLUSH_MS = 1000
const EARLY_MAX = 300

export class Logger {
  readonly file: string
  private sink: ((e: DiagEvent) => void) | null = null
  private buffer: string[] = []
  private timer: NodeJS.Timeout | null = null
  private repeats = new Map<string, { first: number; count: number; event: DiagEvent }>()
  private repeatTimer: NodeJS.Timeout | null = null
  private early: DiagEvent[] | null = []
  private readonly now: () => number
  private readonly maxBytes: number

  constructor(private readonly opts: LoggerOptions) {
    this.file = join(opts.dir, `${opts.app}.log`)
    this.now = opts.now ?? Date.now
    this.maxBytes = opts.maxBytes ?? 5 * 1024 * 1024
    mkdirSync(opts.dir, { recursive: true })
  }

  get session(): string {
    return this.opts.session
  }

  /**
   * Where events also go (the diagnostics sender), or null. `replay` hands it the events of this
   * session's start, logged before diagnostics could resume (e.g. that the last session crashed);
   * only for diagnostics that were already on, never for ones turned on later.
   */
  setSink(sink: ((e: DiagEvent) => void) | null, replay = false): void {
    this.sink = sink
    const early = this.early
    this.early = null
    if (sink && replay && early) for (const e of early) this.toSink(e)
  }

  /** Diagnostics stay off this session: the start's events need not be held any longer. */
  dropEarly(): void {
    this.early = null
  }

  debug(event: string, msg: string, data?: unknown): void {
    this.log('debug', event, msg, data)
  }
  info(event: string, msg: string, data?: unknown): void {
    this.log('info', event, msg, data)
  }
  warn(event: string, msg: string, data?: unknown): void {
    this.log('warn', event, msg, data)
  }
  error(event: string, msg: string, data?: unknown): void {
    this.log('error', event, msg, data)
  }

  log(level: Level, event: string, msg: string, data?: unknown): void {
    const ctx = this.opts.redact()
    const e: DiagEvent = {
      _time: new Date(this.now()).toISOString(), app: this.opts.app, version: this.opts.version, install: this.opts.install,
      session: this.opts.session, level, event, msg: redactText(msg, ctx)
    }
    if (data !== undefined) e.data = JSON.stringify(redactValue(data, ctx))

    // The same event again within a minute is counted; the count goes out when the minute is over.
    // Not for the window's page changes: their order is what tells what the user did.
    const key = `${level}|${event}|${e.msg}`
    const seen = event.startsWith('ui.page') ? undefined : this.repeats.get(key)
    if (seen && this.now() - seen.first < REPEAT_WINDOW_MS) {
      seen.count++
      seen.event = e
      this.repeatTimer ??= setTimeout(() => this.flushRepeats(), REPEAT_WINDOW_MS)
      return
    }
    if (seen) this.emitRepeat(key, seen)
    this.repeats.set(key, { first: this.now(), count: 0, event: e })
    if (this.repeats.size > 500) this.flushRepeats(true)
    this.emit(e)
  }

  /** Writes what is buffered now. `final` (quitting) also writes the repeat counts still open. */
  flush(final = false): void {
    this.flushRepeats(final)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.buffer.length) return
    const text = this.buffer.join('')
    this.buffer = []
    try {
      this.rotate()
      appendFileSync(this.file, text, 'utf8')
    } catch {
      // A log that cannot be written must not take the app down.
    }
  }

  /** The last lines of the local log (current and previous file), for a problem report. */
  async tail(lines: number): Promise<string[]> {
    this.flush()
    const read = async (path: string): Promise<string[]> => (await readFile(path, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    const current = await read(this.file)
    const older = current.length < lines ? await read(this.rotated(1)) : []
    return [...older, ...current].slice(-lines)
  }

  private emit(e: DiagEvent): void {
    this.buffer.push(`${JSON.stringify(e)}\n`)
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS)
    if (this.early && !this.sink && this.early.length < EARLY_MAX) this.early.push(e)
    this.toSink(e)
  }

  private toSink(e: DiagEvent): void {
    try {
      this.sink?.(e)
    } catch {
      // Sending is best effort.
    }
  }

  private emitRepeat(key: string, r: { count: number; event: DiagEvent }): void {
    this.repeats.delete(key)
    if (r.count > 0) this.emit({ ...r.event, msg: `${r.event.msg} (repeated ${r.count} more times)`, count: r.count })
  }

  /** Ends the repeat windows that are over (all of them when `all`), sending their counts. */
  private flushRepeats(all = false): void {
    if (this.repeatTimer) clearTimeout(this.repeatTimer)
    this.repeatTimer = null
    let open = false
    for (const [key, r] of [...this.repeats]) {
      if (all || this.now() - r.first >= REPEAT_WINDOW_MS) this.emitRepeat(key, r)
      else if (r.count > 0) open = true
    }
    if (open) this.repeatTimer = setTimeout(() => this.flushRepeats(), REPEAT_WINDOW_MS / 4)
  }

  private rotated(n: number): string {
    return join(this.opts.dir, `${this.opts.app}.${n}.log`)
  }

  private rotate(): void {
    if (!existsSync(this.file) || statSync(this.file).size < this.maxBytes) return
    rmSync(this.rotated(2), { force: true })
    if (existsSync(this.rotated(1))) renameSync(this.rotated(1), this.rotated(2))
    renameSync(this.file, this.rotated(1))
  }
}
