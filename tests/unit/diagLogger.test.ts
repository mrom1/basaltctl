import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger, type DiagEvent } from '../../src/main/diag/logger'

let dir: string
let now = 0
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bctl-log-'))
  now = Date.parse('2026-12-14T12:00:00Z')
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const make = (maxBytes?: number) =>
  new Logger({ dir, app: 'basaltctl', version: '0.1.0', install: 'inst', session: 'sess', redact: () => ({ home: 'C:\\Users\\alex', secrets: [] }), now: () => now, maxBytes })
const lines = (): DiagEvent[] => readFileSync(join(dir, 'basaltctl.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as DiagEvent)

describe('logger', () => {
  it('writes filtered events with the fixed fields, details as one JSON string', () => {
    const log = make()
    log.warn('server.failed', 'cannot open C:\\Users\\alex\\m.basalt', { path: 'C:\\Users\\alex\\m.basalt', n: 1 })
    log.flush()
    const [e] = lines()
    expect(e).toEqual({
      _time: '2026-12-14T12:00:00.000Z', app: 'basaltctl', version: '0.1.0', install: 'inst', session: 'sess', level: 'warn',
      event: 'server.failed', msg: 'cannot open %USERPROFILE%\\m.basalt', data: '{"path":"%USERPROFILE%\\\\m.basalt","n":1}'
    })
  })

  it('counts an event repeated within a minute instead of writing it each time', () => {
    const log = make()
    const sent: DiagEvent[] = []
    log.setSink((e) => sent.push(e))
    for (let i = 0; i < 50; i++) log.error('x', 'same error')
    log.info('y', 'other')
    expect(sent.map((e) => e.event)).toEqual(['x', 'y'])
    now += 61_000
    vi.advanceTimersByTime(61_000)
    expect(sent.at(-1)).toMatchObject({ event: 'x', count: 49, msg: 'same error (repeated 49 more times)' })
    // After the window the event is new again.
    log.error('x', 'same error')
    expect(sent.at(-1)).toMatchObject({ event: 'x', msg: 'same error' })
  })

  it('writes open repeat counts when quitting', () => {
    const log = make()
    log.error('x', 'again')
    log.error('x', 'again')
    log.flush(true)
    expect(lines().map((e) => e.count ?? 1)).toEqual([1, 1])
  })

  it('rotates the file and keeps two older ones', () => {
    const log = make(300)
    for (let i = 0; i < 20; i++) {
      log.info('e', `line ${i}`)
      log.flush()
    }
    expect(readdirSync(dir).sort()).toEqual(['basaltctl.1.log', 'basaltctl.2.log', 'basaltctl.log'])
  })

  it('tail reads the last lines across the rotation', async () => {
    vi.useRealTimers()
    const log = make(400)
    for (let i = 0; i < 6; i++) {
      log.info('e', `line ${i}`)
      log.flush()
    }
    const tail = await log.tail(4)
    expect(tail.map((l) => (JSON.parse(l) as DiagEvent).msg)).toEqual(['line 2', 'line 3', 'line 4', 'line 5'])
  })

  it('never throws when the sink fails', () => {
    const log = make()
    log.setSink(() => {
      throw new Error('boom')
    })
    expect(() => log.info('e', 'x')).not.toThrow()
  })
})
