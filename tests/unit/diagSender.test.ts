import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DiagCode } from '../../src/main/diag/code'
import type { DiagEvent } from '../../src/main/diag/logger'
import { AxiomSender, type SenderOptions } from '../../src/main/diag/sender'

const code: DiagCode = {
  v: 1, to: 'axiom', url: 'https://eu-central-1.aws.edge.axiom.co', dataset: 'test', token: 'xaat-0123456789', name: 'alex',
  apps: ['basaltctl'], exp: '2026-12-31', iat: '2026-12-14', kid: '0123456789abcdef'
}
const event = (n: number): DiagEvent => ({ _time: new Date(0).toISOString(), app: 'basaltctl', version: '1', install: 'i', session: 's', level: 'info', event: 'test', msg: `m${n}` })

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bctl-sender-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function fakeAxiom(statuses: number[]) {
  const calls: { url: string; headers: Record<string, string>; events: DiagEvent[] }[] = []
  const fetch: SenderOptions['fetch'] = async (url, init) => {
    const events = gunzipSync(init.body).toString('utf8').split('\n').map((l) => JSON.parse(l) as DiagEvent)
    calls.push({ url, headers: init.headers, events })
    const status = statuses.shift() ?? 200
    return { status, text: async () => JSON.stringify({ ingested: events.length, failed: 0 }) }
  }
  return { fetch, calls }
}

function sender(fetch: SenderOptions['fetch'], extra: Partial<SenderOptions> = {}) {
  const rejected: string[] = []
  const s = new AxiomSender({
    code, queueFile: join(dir, 'queue.ndjson'), sentFile: join(dir, 'sent.ndjson'), fetch, onRejected: (r) => rejected.push(r),
    now: () => Date.parse('2026-12-20T00:00:00Z'), intervalMs: 3_600_000, ...extra
  })
  return { s, rejected }
}

describe('diagnostics sender', () => {
  it('sends queued events compressed, with the token and the tester name, and keeps a local copy', async () => {
    const axiom = fakeAxiom([200])
    const { s } = sender(axiom.fetch)
    s.enqueue(event(1))
    s.enqueue(event(2))
    await s.flushNow()
    s.stop()
    expect(axiom.calls).toHaveLength(1)
    expect(axiom.calls[0]!.url).toBe('https://eu-central-1.aws.edge.axiom.co/v1/ingest/test?timestamp-field=_time')
    expect(axiom.calls[0]!.headers['Authorization']).toBe('Bearer xaat-0123456789')
    expect(axiom.calls[0]!.events.map((e) => [e.msg, e.tester])).toEqual([['m1', 'alex'], ['m2', 'alex']])
    expect(s.getStats()).toMatchObject({ queued: 0, sent: 2, lastError: null })
    expect(existsSync(join(dir, 'queue.ndjson'))).toBe(false)
    expect(readFileSync(join(dir, 'sent.ndjson'), 'utf8').trim().split('\n')).toHaveLength(2)
  })

  it('keeps events through a crash: a new sender finds the queue file', async () => {
    const { s } = sender(fakeAxiom([]).fetch)
    s.enqueue(event(1))
    s.stop()
    const axiom = fakeAxiom([200])
    const { s: next } = sender(axiom.fetch)
    expect(next.getStats().queued).toBe(1)
    await next.flushNow()
    next.stop()
    expect(axiom.calls[0]!.events[0]!.msg).toBe('m1')
  })

  it('keeps the queue when Axiom is busy or unreachable, and tries again later', async () => {
    const axiom = fakeAxiom([429, 503])
    const { s } = sender(axiom.fetch)
    s.enqueue(event(1))
    await s.flushNow()
    expect(s.getStats()).toMatchObject({ queued: 1, sent: 0 })
    expect(s.getStats().lastError).toMatch(/429/)
    await s.flushNow()
    expect(s.getStats().queued).toBe(1)
    await s.flushNow()
    s.stop()
    expect(s.getStats()).toMatchObject({ queued: 0, sent: 1, lastError: null })

    const offline = sender(async () => {
      throw new Error('getaddrinfo ENOTFOUND')
    })
    offline.s.enqueue(event(2))
    await offline.s.flushNow()
    offline.s.stop()
    expect(offline.s.getStats().lastError).toMatch(/Could not reach eu-central-1\.aws\.edge\.axiom\.co/)
  })

  it('turns diagnostics off when the token is refused', async () => {
    const { s, rejected } = sender(fakeAxiom([403]).fetch)
    s.enqueue(event(1))
    await s.flushNow()
    s.stop()
    expect(rejected[0]).toMatch(/no longer accepts/)
  })

  it('stops after the code\'s last day without sending', async () => {
    const axiom = fakeAxiom([200])
    const { s, rejected } = sender(axiom.fetch, { now: () => Date.parse('2027-01-01T00:00:01Z') })
    s.enqueue(event(1))
    await s.flushNow()
    s.stop()
    expect(axiom.calls).toHaveLength(0)
    expect(rejected[0]).toMatch(/ended on 2026-12-31/)
  })

  it('caps the queue (oldest go) and the events per session', async () => {
    const { s } = sender(fakeAxiom([]).fetch, { maxQueue: 3, maxPerSession: 5 })
    for (let i = 1; i <= 8; i++) s.enqueue(event(i))
    s.stop()
    // 5 accepted + one diag.capped notice, of which the queue keeps the last 3.
    const queued = readFileSync(join(dir, 'queue.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as DiagEvent)
    expect(queued.map((e) => e.event === 'diag.capped' ? 'capped' : e.msg)).toEqual(['m4', 'm5', 'capped'])
    expect(s.getStats().dropped).toBe(3 + 3)
  })

  it('sends large queues in batches', async () => {
    const axiom = fakeAxiom([])
    const { s } = sender(axiom.fetch, { batchSize: 2 })
    for (let i = 1; i <= 5; i++) s.enqueue(event(i))
    await s.flushNow()
    s.stop()
    expect(axiom.calls.map((c) => c.events.length)).toEqual([2, 2, 1])
  })

  it('discard deletes what was not sent', () => {
    const { s } = sender(fakeAxiom([]).fetch)
    s.enqueue(event(1))
    s.discard()
    s.enqueue(event(2))
    expect(existsSync(join(dir, 'queue.ndjson'))).toBe(false)
  })
})
