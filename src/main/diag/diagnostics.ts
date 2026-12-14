import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DiagCodeInfo, DiagStatus } from '@shared/ipc'
import { DiagCodeError, parseCode, type DiagCode } from './code'
import { TRUSTED_KEYS } from './keys'
import type { Logger } from './logger'
import { AxiomSender, type SenderOptions } from './sender'

// Diagnostics on or off. The state lives in the user's AppData (diagnostics.json), never in a portable
// settings file: a copied basaltctl folder must not carry someone's code to another PC. The only way to
// turn it on is pasting a code and confirming (enable); there is no flag, link or variable for it.

interface StoredState {
  installId: string
  code: string | null
}

const STATE_FILE = 'diagnostics.json'

/** The random install id (made on first use), for the logger before diagnostics start. */
export function installId(dir: string): string {
  return readState(dir).installId
}

function readState(dir: string): StoredState {
  const path = join(dir, STATE_FILE)
  try {
    const s = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredState>
    if (typeof s.installId === 'string' && s.installId) return { installId: s.installId, code: typeof s.code === 'string' ? s.code : null }
  } catch {
    // Missing or damaged: start fresh.
  }
  const fresh = { installId: randomUUID(), code: null }
  try {
    writeFileSync(path, JSON.stringify(fresh), 'utf8')
  } catch {
    // Still works for this session.
  }
  return fresh
}

export const infoOf = (c: DiagCode): DiagCodeInfo => ({ name: c.name, dataset: c.dataset, host: new URL(c.url).host, apps: c.apps, exp: c.exp, iat: c.iat })

export interface DiagnosticsOptions {
  dir: string
  app: string
  logger: Logger
  fetch: SenderOptions['fetch']
  onChange(status: DiagStatus): void
  /** Versions, Windows, GPU and the like, sent when diagnostics start. */
  systemInfo(): Promise<unknown>
  now?: () => number
  trustedKeys?: readonly string[]
}

export class Diagnostics {
  private code: DiagCode | null = null
  private sender: AxiomSender | null = null
  private offReason: string | null = null
  private readonly queueFile: string
  private readonly sentFile: string

  constructor(private readonly opts: DiagnosticsOptions) {
    this.queueFile = join(opts.dir, 'diagnostics-queue.ndjson')
    this.sentFile = join(opts.dir, 'logs', 'diagnostics-sent.ndjson')
  }

  private parse(text: string): DiagCode {
    return parseCode(text, { trustedKeys: this.opts.trustedKeys ?? TRUSTED_KEYS, app: this.opts.app, now: (this.opts.now ?? Date.now)() })
  }

  /** Resumes diagnostics if they were on and the code still works. */
  init(): void {
    const { code } = readState(this.opts.dir)
    if (!code) {
      this.opts.logger.dropEarly()
      return
    }
    try {
      // Were on before: the events of this start (e.g. that the last session crashed) go along.
      this.start(this.parse(code), true)
      this.opts.logger.info('diag.resumed', `Diagnostics on for ${this.code!.name} until ${this.code!.exp}`)
    } catch (e) {
      this.turnOff(e instanceof DiagCodeError ? e.message : `Diagnostics stopped: ${(e as Error).message}`)
    }
  }

  status(): DiagStatus {
    return {
      on: !!this.code, code: this.code ? infoOf(this.code) : null, stats: this.sender?.getStats() ?? null,
      offReason: this.offReason, logDir: join(this.opts.dir, 'logs'), sentFile: this.sentFile
    }
  }

  /** What a code would do, for the confirmation; throws with the reason it is not accepted. */
  inspect(text: string): DiagCodeInfo {
    return infoOf(this.parse(text))
  }

  async enable(text: string): Promise<DiagStatus> {
    const code = this.parse(text)
    this.stopSender()
    this.save(text.replace(/\s+/g, ''))
    this.offReason = null
    this.start(code)
    this.opts.logger.info('diag.on', `Diagnostics turned on for ${code.name} until ${code.exp}`, await this.opts.systemInfo().catch(() => null))
    await this.sender?.flushNow()
    return this.changed()
  }

  /** Turns diagnostics off by the user's choice: what was not sent yet is deleted. */
  disable(): DiagStatus {
    this.opts.logger.info('diag.off', 'Diagnostics turned off')
    this.turnOff(null)
    return this.status()
  }

  /** Sends what is queued now, e.g. right after a problem report. */
  async flushNow(): Promise<void> {
    await this.sender?.flushNow()
  }

  /** The last lines of what was sent, for the user to read. */
  async sentText(lines = 300): Promise<string> {
    const text = await readFile(this.sentFile, 'utf8').catch(() => '')
    return text.split('\n').filter(Boolean).slice(-lines).join('\n')
  }

  /** Quitting: sending stops, the queue stays for the next start. */
  dispose(): void {
    this.sender?.stop()
  }

  private start(code: DiagCode, replay = false): void {
    this.code = code
    this.sender = new AxiomSender({
      code, queueFile: this.queueFile, sentFile: this.sentFile, fetch: this.opts.fetch, now: this.opts.now,
      onRejected: (reason) => {
        this.opts.logger.warn('diag.rejected', reason)
        this.turnOff(reason)
      },
      onChange: () => this.changed()
    })
    this.opts.logger.setSink((e) => this.sender?.enqueue(e), replay)
    this.sender.start()
  }

  private stopSender(): void {
    this.opts.logger.setSink(null)
    this.sender?.discard()
    this.sender = null
    this.code = null
  }

  private turnOff(reason: string | null): void {
    this.stopSender()
    // Also a queue left by a session whose code no longer works.
    rmSync(this.queueFile, { force: true })
    this.save(null)
    this.offReason = reason
    this.changed()
  }

  private save(code: string | null): void {
    const state = readState(this.opts.dir)
    writeFileSync(join(this.opts.dir, STATE_FILE), JSON.stringify({ ...state, code }), 'utf8')
  }

  private changed(): DiagStatus {
    const s = this.status()
    this.opts.onChange(s)
    return s
  }
}
