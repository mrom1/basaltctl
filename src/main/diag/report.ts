import { randomBytes } from 'node:crypto'
import { GITHUB_REPO } from '@shared/branding'
import type { CheckResult, DiagStatus, ProblemReport, ProblemReportInput, RunRecord, ServerState } from '@shared/ipc'
import type { PendingDownload, Settings } from '@shared/settings'
import type { DiagEvent } from './logger'
import { redactText, redactValue, type RedactContext } from './redact'

// A problem report: what the user wrote plus the state of the app and the end of its log, as one text
// file. It is built and shown in full before anything happens with it; everything in it went through
// the same filter as the log.

export interface ReportParts {
  input: ProblemReportInput
  system: Record<string, unknown>
  settings: Settings
  server: ServerState
  runs: RunRecord[]
  checks: CheckResult[]
  downloads: PendingDownload[]
  diag: DiagStatus
  /** Lines of the local log, one JSON event each. */
  log: string[]
}

const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CONTACT_SLOT = '\u0000contact\u0000'

export function reportId(bytes: Buffer = randomBytes(6)): string {
  return `R-${[...bytes].map((b) => ID_CHARS[b % ID_CHARS.length]).join('')}`
}

/** The settings without secrets and bulk: no network key, no energy history, checksums only counted. */
export function settingsForReport(s: Settings): unknown {
  const { lanKey, energyHours, benchmarks, models, ...rest } = s
  return {
    ...rest,
    lanKey: lanKey ? '[set]' : null,
    energyHours: `${energyHours.length} hours recorded`,
    benchmarks: benchmarks.slice(0, 3),
    models: { ...models, checksums: `${Object.keys(models.checksums).length} recorded` }
  }
}

/** One log event as a readable line. */
export function logLine(json: string): string {
  try {
    const e = JSON.parse(json) as DiagEvent
    return `${e._time} ${e.level.toUpperCase().padEnd(5)} ${e.event}: ${e.msg}${e.data ? ` ${e.data}` : ''}`
  } catch {
    return json
  }
}

const section = (title: string, body: string): string => `## ${title}\n\n${body.trim() || '(none)'}\n`
const json = (v: unknown): string => JSON.stringify(v, null, 2)

export function buildReport(parts: ReportParts, ctx: RedactContext, now: number, id = reportId()): ProblemReport {
  const { input } = parts
  const system = Object.entries(parts.system).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n')
  const checks = parts.checks.map((c) => `[${c.status}] ${c.label}: ${c.detail}`).join('\n')
  const runs = parts.runs.map((r) =>
    [`${r.profileName}: started ${new Date(r.startedAt).toISOString()}, ${r.endedAt ? `ended ${new Date(r.endedAt).toISOString()}, exit ${r.exitCode}` : 'running'}${r.error ? `, ${r.error}` : ''}`,
      ...r.lines.slice(-80).map((l) => `  ${new Date(l.t).toISOString()} ${l.stream} ${l.text}`)].join('\n')
  ).join('\n\n')
  const diag = parts.diag.on && parts.diag.code ? `On, as ${parts.diag.code.name} until ${parts.diag.code.exp}` : 'Off'

  const raw = [
    `basaltctl problem report ${id}`,
    `Created ${new Date(now).toISOString()}`,
    'Private parts (keys, tokens, your user name in paths, e-mail and network addresses) were removed.',
    section('What happened', input.what),
    section('What was expected', input.expected),
    // Filled in after filtering: the user typed it so they can be reached, an e-mail address included.
    section('Contact', input.contact.trim() ? CONTACT_SLOT : ''),
    section('System', system),
    section('Checks', checks),
    section('Server now', json(parts.server)),
    section('Last server runs', runs),
    section('Unfinished downloads', parts.downloads.map((d) => `${d.repo} ${d.pack.path} -> ${d.destDir}`).join('\n')),
    section('Diagnostics', diag),
    section('Settings (secrets removed)', json(settingsForReport(parts.settings))),
    section(`Log (last ${parts.log.length} lines)`, parts.log.map(logLine).join('\n'))
  ].join('\n')

  const contact = input.contact.replace(/\s+/g, ' ').trim().slice(0, 200)
  const text = redactLines(raw.replace(/\r/g, ''), ctx).replace(CONTACT_SLOT, () => contact)
  const fileName = `basaltctl-report-${id}.txt`
  return { id, createdAt: now, fileName, text, issueUrl: issueUrl(id, fileName, redactValue(input, ctx), parts, ctx) }
}

/** Filters line by line, so the length cap applies per line, not to the whole report. */
function redactLines(text: string, ctx: RedactContext): string {
  return text.split('\n').map((l) => redactText(l, ctx)).join('\n')
}

const ISSUE_BODY_MAX = 6000

export function issueUrl(id: string, fileName: string, input: ProblemReportInput, parts: ReportParts, ctx: RedactContext): string {
  const s = parts.system
  const failing = parts.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => `- ${c.status}: ${c.label}: ${c.detail}`)
  const env = ['basaltctl', 'basalt', 'windows', 'gpu'].filter((k) => s[k] !== undefined).map((k) => `- ${k}: ${String(s[k])}`)
  let body = [
    '### What happened', input.what.trim() || '_(not filled in)_', '',
    '### What was expected', input.expected.trim() || '_(not filled in)_', '',
    '### Environment', ...env, '',
    ...(failing.length ? ['### Checks that are not OK', ...failing, ''] : []),
    `Report ${id}. **Please attach \`${fileName}\`** (it is in your Downloads folder; drag it into this box). It holds the log and settings, with private parts removed; have a look before attaching it.`
  ].join('\n')
  body = redactLines(body, ctx)
  if (body.length > ISSUE_BODY_MAX) body = `${body.slice(0, ISSUE_BODY_MAX)}\n…`
  const title = input.what.trim().split('\n')[0]?.slice(0, 80) || `Problem report ${id}`
  return `https://github.com/${GITHUB_REPO}/issues/new?${new URLSearchParams({ title: redactText(title, ctx), body })}`
}
