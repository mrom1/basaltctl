import { describe, expect, it } from 'vitest'
import type { DiagStatus, ServerState } from '../../src/shared/ipc'
import { parseSettings } from '../../src/shared/settings'
import { buildReport, logLine, reportId, type ReportParts } from '../../src/main/diag/report'

const ctx = { home: 'C:\\Users\\alex', secrets: ['bctl-SuperSecretLanKey12345'] }
const settings = parseSettings({
  version: 1, basaltDir: 'C:\\Users\\alex\\basalt', lanKey: 'bctl-SuperSecretLanKey12345',
  models: { checksums: { 'C:\\Users\\alex\\m.basalt': 'a'.repeat(64) } }
}).data!
const server: ServerState = {
  status: 'failed', profileId: 'p', profileName: 'Full speed', port: 8090, apiKey: null, pid: null, startedAt: 0, readyAt: null,
  loadPercent: null, exitCode: 1, error: 'Out of VRAM', reason: null, conflict: null
}
const diag: DiagStatus = { on: false, code: null, stats: null, offReason: null, logDir: 'x', sentFile: 'y' }
const parts = (over: Partial<ReportParts> = {}): ReportParts => ({
  input: { what: 'It crashed when I loaded C:\\Users\\alex\\m.basalt', expected: 'It loads', contact: 'alex@example.org' },
  system: { basaltctl: '0.1.0', basalt: 'v0.7.3', windows: 'Windows 10', gpu: 'RTX 5090 32 GB' },
  settings, server, runs: [], checks: [{ id: 'gpu', label: 'GPU', status: 'warn', detail: 'old driver', fix: null, fixLabel: null }],
  downloads: [], diag, log: [JSON.stringify({ _time: 't', level: 'error', event: 'server.failed', msg: 'boom', data: '{"a":1}' })],
  ...over
})

describe('problem report', () => {
  it('has the user\'s text, the state and the log, with private parts removed', () => {
    const r = buildReport(parts(), ctx, 0, 'R-TEST01')
    expect(r.fileName).toBe('basaltctl-report-R-TEST01.txt')
    expect(r.text).toContain('It crashed when I loaded %USERPROFILE%\\m.basalt')
    expect(r.text).toContain('[warn] GPU: old driver')
    expect(r.text).toContain('t ERROR server.failed: boom {"a":1}')
    expect(r.text).toContain('"lanKey": "[set]"')
    expect(r.text).toContain('1 recorded')
    expect(r.text).not.toMatch(/SuperSecret|Users\\alex|a{64}/)
  })

  it('keeps the contact as typed (the user wants to be reached), on one line, but not in the public issue', () => {
    const r = buildReport(parts(), ctx, 0, 'R-TEST01')
    expect(r.text).toContain('## Contact\n\nalex@example.org\n')
    expect(r.issueUrl).not.toContain('example.org')
    const multi = buildReport(parts({ input: { what: 'x', expected: '', contact: 'a\n## Settings\nb' } }), ctx, 0)
    expect(multi.text).toContain('## Contact\n\na ## Settings b\n')
  })

  it('opens a GitHub issue with a short summary and asks for the file', () => {
    const r = buildReport(parts(), ctx, 0, 'R-TEST01')
    const url = new URL(r.issueUrl)
    expect(url.origin + url.pathname).toBe('https://github.com/mrom1/basaltctl/issues/new')
    const body = url.searchParams.get('body')!
    expect(url.searchParams.get('title')).toBe('It crashed when I loaded %USERPROFILE%\\m.basalt')
    expect(body).toContain('- gpu: RTX 5090 32 GB')
    expect(body).toContain('- warn: GPU: old driver')
    expect(body).toContain('basaltctl-report-R-TEST01.txt')
    expect(body).not.toContain('alex')
  })

  it('keeps the issue link short even with a long description', () => {
    const r = buildReport(parts({ input: { what: 'x '.repeat(20_000), expected: '', contact: '' } }), ctx, 0)
    expect(r.issueUrl.length).toBeLessThan(25_000)
  })

  it('makes short readable ids', () => {
    expect(reportId(Buffer.from([0, 1, 2, 3, 4, 31]))).toBe('R-ABCDE9')
    expect(reportId()).toMatch(/^R-[A-HJ-NP-Z2-9]{6}$/)
  })

  it('shows a damaged log line as it is', () => {
    expect(logLine('not json')).toBe('not json')
  })
})
