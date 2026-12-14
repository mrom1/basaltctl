import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DiagStatus } from '../../src/shared/ipc'
import { generateSigningKey, makeCode } from '../../src/main/diag/code'
import { Diagnostics, installId } from '../../src/main/diag/diagnostics'
import { Logger, type DiagEvent } from '../../src/main/diag/logger'
import type { SenderOptions } from '../../src/main/diag/sender'

const key = generateSigningKey()
const NOW = Date.parse('2026-12-14T12:00:00Z')
const code = makeCode({
  url: 'https://eu-central-1.aws.edge.axiom.co', dataset: 'logs', token: 'xaat-0123456789', name: 'alex', apps: ['basaltctl'], exp: '2026-12-31', iat: '2026-12-14'
}, key.privateJwk)

let dir: string
let sent: DiagEvent[]
let statuses: number[]
const fetch: SenderOptions['fetch'] = async (_url, init) => {
  sent.push(...gunzipSync(init.body).toString('utf8').split('\n').map((l) => JSON.parse(l) as DiagEvent))
  return { status: statuses.shift() ?? 200, text: async () => '{}' }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bctl-diag-'))
  sent = []
  statuses = []
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** One app start: a logger and diagnostics over the same folder. */
function session() {
  const log = new Logger({ dir: join(dir, 'logs'), app: 'basaltctl', version: '1', install: 'i', session: 's', redact: () => ({ home: '', secrets: [] }), now: () => NOW })
  const changes: DiagStatus[] = []
  const diag = new Diagnostics({
    dir, app: 'basaltctl', logger: log, fetch, onChange: (s) => changes.push(s), systemInfo: async () => ({ gpu: 'test' }), now: () => NOW, trustedKeys: [key.publicKey]
  })
  return { log, diag, changes }
}

describe('diagnostics', () => {
  it('turned on mid-session: sends from then on, not what came before', async () => {
    const { log, diag } = session()
    log.info('before', 'private-ish earlier event')
    const s = await diag.enable(code)
    expect(s).toMatchObject({ on: true, code: { name: 'alex', host: 'eu-central-1.aws.edge.axiom.co' } })
    log.info('after', 'x')
    await diag.flushNow()
    diag.dispose()
    expect(sent.map((e) => e.event)).toEqual(['diag.on', 'after'])
    expect(sent[0]!.data).toBe('{"gpu":"test"}')
  })

  it('on at start: resumes, and the start\'s events (a crash before) go along', async () => {
    const first = session()
    await first.diag.enable(code)
    first.diag.dispose()
    sent = []

    const { log, diag } = session()
    log.warn('app.unclean_exit', 'last session crashed')
    diag.init()
    await diag.flushNow()
    diag.dispose()
    expect(sent.map((e) => e.event)).toEqual(['app.unclean_exit', 'diag.resumed'])
  })

  it('off at start: nothing is held back or sent', async () => {
    const { log, diag } = session()
    log.warn('app.unclean_exit', 'x')
    diag.init()
    expect(diag.status().on).toBe(false)
    expect(sent).toEqual([])
  })

  it('a stored code that no longer works turns itself off with the reason', () => {
    const first = session()
    // Stored directly, as if the code had worked before and the key was dropped since.
    void first.diag.enable(code)
    first.diag.dispose()
    const log = new Logger({ dir: join(dir, 'logs'), app: 'basaltctl', version: '1', install: 'i', session: 's2', redact: () => ({ home: '', secrets: [] }) })
    const other = new Diagnostics({
      dir, app: 'basaltctl', logger: log, fetch, onChange: () => {}, systemInfo: async () => ({}), now: () => NOW, trustedKeys: [generateSigningKey().publicKey]
    })
    other.init()
    expect(other.status()).toMatchObject({ on: false })
    expect(other.status().offReason).toMatch(/not made by the app's developer/)
    expect(JSON.parse(readFileSync(join(dir, 'diagnostics.json'), 'utf8')).code).toBeNull()
  })

  it('a refused token turns diagnostics off and deletes the queue', async () => {
    const { log, diag } = session()
    statuses = [403]
    await diag.enable(code)
    log.info('more', 'x')
    expect(diag.status()).toMatchObject({ on: false })
    expect(diag.status().offReason).toMatch(/no longer accepts/)
    expect(existsSync(join(dir, 'diagnostics-queue.ndjson'))).toBe(false)
  })

  it('turning off deletes what was not sent and stops sending', async () => {
    const { log, diag } = session()
    await diag.enable(code)
    sent = []
    log.info('queued', 'x')
    expect(diag.disable()).toMatchObject({ on: false, offReason: null })
    log.info('later', 'y')
    await diag.flushNow()
    expect(sent).toEqual([])
    expect(existsSync(join(dir, 'diagnostics-queue.ndjson'))).toBe(false)
  })

  it('keeps the install id across sessions and the code out of everything but its own file', async () => {
    const id = installId(dir)
    expect(installId(dir)).toBe(id)
    const a = session()
    await a.diag.enable(`\n${code.slice(0, 40)}\n${code.slice(40)}  `)
    a.diag.dispose()
    const stored = JSON.parse(readFileSync(join(dir, 'diagnostics.json'), 'utf8'))
    expect(stored).toEqual({ installId: id, code })
    expect(installId(dir)).toBe(id)
  })
})

describe('logger page changes', () => {
  it('are never merged, so their order stays', () => {
    const log = new Logger({ dir: join(dir, 'logs'), app: 'basaltctl', version: '1', install: 'i', session: 's', redact: () => ({ home: '', secrets: [] }), now: () => NOW })
    const got: string[] = []
    log.setSink((e) => got.push(e.msg))
    for (const p of ['settings', 'checks', 'settings', 'settings']) log.info('ui.page', p)
    expect(got).toEqual(['settings', 'checks', 'settings', 'settings'])
  })
})
