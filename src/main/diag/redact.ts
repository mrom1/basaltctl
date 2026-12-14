// Takes private things out of log text before it is written to the local log or sent: secrets (keys,
// tokens), the user's name in paths, e-mail and network addresses, and the start of a message that
// Basalt prints with --debug. Lines are also cut to a maximum length, so a long error cannot carry a
// whole request along.

export interface RedactContext {
  /** The user's profile folder, e.g. C:\Users\alex; shown as %USERPROFILE%. */
  home: string
  /** Values that must never appear, e.g. the network API key; at least 8 characters to count. */
  secrets: readonly string[]
}

export const MAX_LINE = 2000

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The forms a Windows path can take in a log line: backslashes, forward slashes, JSON-escaped backslashes. */
function pathForms(path: string): string[] {
  const back = path.replace(/\//g, '\\').replace(/\\+$/, '')
  return [...new Set([back, back.replace(/\\/g, '/'), back.replace(/\\/g, '\\\\')])]
}

const PATTERNS: [RegExp, string][] = [
  // Basalt --debug: "[server] req ... last='user':'<first 80 characters of the message>'"
  [/(\[server\] req .*?last=)'?[^:\s]*'?:.*$/, '$1[removed]'],
  [/\bhf_[A-Za-z0-9]{16,}/g, 'hf_[removed]'],
  [/\bxa[ap]t-[A-Za-z0-9-]{8,}/g, 'xaat-[removed]'],
  [/\bbctl-[A-Za-z0-9_-]{16,}/g, 'bctl-[removed]'],
  [/\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{16,}/g, 'gh_[removed]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, 'sk-[removed]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [removed]'],
  [/\b((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',;&]{6,}/gi, '$1[removed]'],
  [/([?&](?:token|key|sig|signature|access_token)=)[^&\s]+/gi, '$1[removed]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]'],
  // Other users' profile folders (the own one is %USERPROFILE% by then).
  [/([A-Za-z]:[\\/]+Users[\\/]+)(?!Public\b|Default\b)[^\\/\s"']+/gi, '$1[user]']
]

/** IPv4 addresses other than loopback and 0.0.0.0, which say nothing about the user. */
const IPV4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g

export function redactText(text: string, ctx: RedactContext): string {
  let out = text
  for (const secret of ctx.secrets) {
    if (secret.length >= 8) out = out.split(secret).join('[secret]')
  }
  if (ctx.home) {
    for (const form of pathForms(ctx.home)) out = out.replace(new RegExp(escapeRe(form), 'gi'), '%USERPROFILE%')
  }
  for (const [re, to] of PATTERNS) out = out.replace(re, to)
  out = out.replace(IPV4, (m, a: string) => (a === '127' || m === '0.0.0.0' ? m : '[ip]'))
  if (out.length > MAX_LINE) out = `${out.slice(0, MAX_LINE)}…[${out.length - MAX_LINE} characters cut]`
  return out
}

/** redactText on every string in a value (object keys stay); text with several lines is cut per line. */
export function redactValue<T>(value: T, ctx: RedactContext): T {
  if (typeof value === 'string') return value.split('\n').map((l) => redactText(l, ctx)).join('\n') as T
  if (Array.isArray(value)) return value.map((v) => redactValue(v, ctx)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v, ctx)])) as T
  }
  return value
}
