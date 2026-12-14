import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import type { DiagSendStats } from '@shared/ipc'
import { expiresAt, type DiagCode } from './code'
import type { DiagEvent } from './logger'

// Sends diagnostics events to Axiom in batches. Events wait in a queue file first, so a crash or a
// lost connection loses nothing; the queue and the number of events per session are capped, so a bug
// that logs in a loop cannot use up the plan. Every batch that went out is also appended to a local
// "sent" file the user can read.

export interface SenderOptions {
  code: DiagCode
  queueFile: string
  sentFile: string
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array }) => Promise<{ status: number; text(): Promise<string> }>
  /** The code no longer works (revoked token, end date): diagnostics must turn off. */
  onRejected(reason: string): void
  onChange?(): void
  now?: () => number
  intervalMs?: number
  maxQueue?: number
  maxPerSession?: number
  batchSize?: number
}

export type SenderStats = DiagSendStats

const MAX_BACKOFF_MS = 30 * 60_000

export class AxiomSender {
  private queue: DiagEvent[] = []
  private stats: SenderStats = { queued: 0, sent: 0, dropped: 0, lastSentAt: null, lastError: null, nextTryAt: null }
  private accepted = 0
  private capped = false
  private failures = 0
  private timer: NodeJS.Timeout | null = null
  private sending: Promise<void> | null = null
  private stopped = false
  private readonly now: () => number
  private readonly maxQueue: number
  private readonly maxPerSession: number
  private readonly batchSize: number

  constructor(private readonly opts: SenderOptions) {
    this.now = opts.now ?? Date.now
    this.maxQueue = opts.maxQueue ?? 5000
    this.maxPerSession = opts.maxPerSession ?? 20_000
    this.batchSize = opts.batchSize ?? 1000
    // What a crash or the last quit left unsent.
    if (existsSync(opts.queueFile)) {
      for (const line of readFileSync(opts.queueFile, 'utf8').split('\n')) {
        try {
          if (line.trim()) this.queue.push(JSON.parse(line) as DiagEvent)
        } catch {
          // A line cut by a crash.
        }
      }
      this.trim()
    }
    this.stats.queued = this.queue.length
  }

  getStats(): SenderStats {
    return { ...this.stats, queued: this.queue.length }
  }

  enqueue(e: DiagEvent): void {
    if (this.stopped) return
    if (this.accepted >= this.maxPerSession) {
      if (!this.capped) {
        this.capped = true
        const { data: _data, count: _count, ...base } = e
        this.push({ ...base, tester: this.opts.code.name, level: 'warn', event: 'diag.capped', msg: `More than ${this.maxPerSession} events this session; the rest stays in the local log only.` })
      }
      this.stats.dropped++
      return
    }
    this.accepted++
    this.push({ ...e, tester: this.opts.code.name })
  }

  /** Sends now and every interval after. */
  start(): void {
    this.schedule(0)
  }

  /** Stops sending; what is queued stays for next time. */
  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Stops and deletes what was not sent (diagnostics turned off: nothing goes out afterwards). */
  discard(): void {
    this.stop()
    this.queue = []
    rmSync(this.opts.queueFile, { force: true })
  }

  /** Sends everything queued now (e.g. right after a problem report). */
  async flushNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    await this.send()
    if (!this.stopped) this.schedule(this.delay())
  }

  private push(e: DiagEvent): void {
    this.queue.push(e)
    let trimmed = false
    if (this.queue.length > this.maxQueue) trimmed = this.trim()
    try {
      if (trimmed) this.writeQueue()
      else appendFileSync(this.opts.queueFile, `${JSON.stringify(e)}\n`, 'utf8')
    } catch {
      // The queue file is a safety net; the queue in memory still sends.
    }
  }

  /** Drops the oldest events over the cap. */
  private trim(): boolean {
    const over = this.queue.length - this.maxQueue
    if (over <= 0) return false
    this.queue.splice(0, over)
    this.stats.dropped += over
    return true
  }

  private writeQueue(): void {
    writeFileSync(this.opts.queueFile, this.queue.map((e) => `${JSON.stringify(e)}\n`).join(''), 'utf8')
  }

  private delay(): number {
    const interval = this.opts.intervalMs ?? 60_000
    return this.failures ? Math.min(MAX_BACKOFF_MS, interval * 2 ** this.failures) : interval
  }

  private schedule(ms: number): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.stats.nextTryAt = this.now() + ms
    this.timer = setTimeout(() => {
      this.timer = null
      void this.send().finally(() => this.schedule(this.delay()))
    }, ms)
  }

  private send(): Promise<void> {
    this.sending ??= this.sendBatches().finally(() => {
      this.sending = null
      this.opts.onChange?.()
    })
    return this.sending
  }

  private async sendBatches(): Promise<void> {
    if (this.now() >= expiresAt(this.opts.code)) {
      this.opts.onRejected(`The diagnostics code ended on ${this.opts.code.exp}.`)
      return
    }
    while (this.queue.length && !this.stopped) {
      const batch = this.queue.slice(0, this.batchSize)
      const body = gzipSync(Buffer.from(batch.map((e) => JSON.stringify(e)).join('\n'), 'utf8'))
      let status: number
      let text = ''
      try {
        const res = await this.opts.fetch(`${this.opts.code.url}/v1/ingest/${encodeURIComponent(this.opts.code.dataset)}?timestamp-field=_time`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.opts.code.token}`, 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' },
          body
        })
        status = res.status
        text = await res.text().catch(() => '')
      } catch (error) {
        this.failures++
        this.stats.lastError = `Could not reach ${new URL(this.opts.code.url).host}: ${(error as Error).message}`
        return
      }

      if (status === 401 || status === 403) {
        this.opts.onRejected('Axiom no longer accepts this diagnostics code (it was revoked or has run out).')
        return
      }
      if (status === 429 || status >= 500) {
        this.failures++
        this.stats.lastError = `Axiom answered ${status}; trying again later.`
        return
      }
      // Sent, or refused for its content (4xx): either way the batch leaves the queue, so it cannot block it.
      this.queue.splice(0, batch.length)
      this.writeQueueSafe()
      this.failures = 0
      if (status >= 200 && status < 300) {
        let failed = 0
        try {
          failed = (JSON.parse(text) as { failed?: number }).failed ?? 0
        } catch {
          // No body to read.
        }
        this.stats.sent += batch.length - failed
        this.stats.dropped += failed
        this.stats.lastSentAt = this.now()
        this.stats.lastError = failed ? `Axiom refused ${failed} of ${batch.length} events.` : null
        this.recordSent(batch)
      } else {
        this.stats.dropped += batch.length
        this.stats.lastError = `Axiom refused a batch (${status}): ${text.slice(0, 200)}`
      }
    }
  }

  private writeQueueSafe(): void {
    try {
      if (this.queue.length) this.writeQueue()
      else rmSync(this.opts.queueFile, { force: true })
    } catch {
      // See push().
    }
  }

  /** The local copy of what went out (2 MB, one older file kept). */
  private recordSent(batch: DiagEvent[]): void {
    try {
      const file = this.opts.sentFile
      if (existsSync(file) && statSync(file).size > 2 * 1024 * 1024) renameSync(file, file.replace(/\.ndjson$/, '.1.ndjson'))
      appendFileSync(file, batch.map((e) => `${JSON.stringify(e)}\n`).join(''), 'utf8')
    } catch {
      // Only a copy.
    }
  }
}
