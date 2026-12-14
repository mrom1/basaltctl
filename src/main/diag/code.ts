import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'

/** An Ed25519 private key as JWK, as stored by tools/diag-code.mjs keygen. */
export interface SigningJwk {
  kty: string
  crv: string
  /** The public key, base64url. */
  x: string
  d: string
}

// Diagnostics codes: what a tester pastes to let an app send detailed logs. A code is
//   diag1.<payload>.<signature>
// with the payload JSON in base64url and an Ed25519 signature over "diag1.<payload>", exactly as received.
// Only codes signed with a key the app trusts are accepted, so nobody else can make one that sends a
// user's logs somewhere else. The payload is readable by anyone holding the code (it is signed, not
// encrypted): the token in it must only be allowed to ingest into one dataset.
//
// No imports besides node:crypto: tools/diag-code.mjs runs this file directly with Node's type stripping.

export const CODE_PREFIX = 'diag1'

export interface DiagCode {
  v: 1
  /** The service; only Axiom so far. */
  to: 'axiom'
  /** The ingest base, e.g. https://eu-central-1.aws.edge.axiom.co. Must be https on axiom.co. */
  url: string
  dataset: string
  /** An Axiom API token that can only ingest into the dataset. */
  token: string
  /** Who the logs are from, e.g. a tester's name; every event carries it. */
  name: string
  /** Apps that accept the code. */
  apps: string[]
  /** Last day the code works, YYYY-MM-DD (UTC). */
  exp: string
  /** Day the code was made, YYYY-MM-DD. */
  iat: string
  /** Which signing key made it: the first 16 hex digits of the SHA-256 of the public key. */
  kid: string
}

export class DiagCodeError extends Error {}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString('base64url')

/** Short id of a public key (base64url of the raw 32 bytes). */
export function keyId(publicKey: string): string {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 16)
}

export function generateSigningKey(): { privateJwk: SigningJwk; publicKey: string } {
  const { privateKey } = generateKeyPairSync('ed25519')
  const privateJwk = privateKey.export({ format: 'jwk' }) as SigningJwk
  return { privateJwk, publicKey: privateJwk.x }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Checks a payload's fields; throws DiagCodeError naming the first problem. */
export function checkPayload(p: unknown): DiagCode {
  const fail = (why: string): never => {
    throw new DiagCodeError(why)
  }
  if (!p || typeof p !== 'object') fail('The code holds no settings.')
  const c = p as Record<string, unknown>
  if (c['v'] !== 1) fail('This code is for a newer version of the app.')
  if (c['to'] !== 'axiom') fail(`Unknown destination "${String(c['to'])}".`)
  let url: URL | null = null
  try {
    url = new URL(String(c['url']))
  } catch {
    fail('The code has no valid address.')
  }
  const host = url!.hostname.toLowerCase()
  if (url!.protocol !== 'https:' || !(host === 'axiom.co' || host.endsWith('.axiom.co')) || url!.username || url!.password) {
    fail(`The code sends to ${url!.host}; only https addresses on axiom.co are allowed.`)
  }
  if (typeof c['dataset'] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(c['dataset'])) fail('The code has no valid dataset.')
  if (typeof c['token'] !== 'string' || !/^xaat-[A-Za-z0-9-]{8,200}$/.test(c['token'])) fail('The code has no valid ingest token.')
  if (typeof c['name'] !== 'string' || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(c['name'])) fail('The code has no valid name.')
  if (!Array.isArray(c['apps']) || !c['apps'].length || !c['apps'].every((a) => typeof a === 'string' && /^[a-z0-9._-]{1,40}$/.test(a))) {
    fail('The code names no apps.')
  }
  if (typeof c['exp'] !== 'string' || !DATE.test(c['exp']) || Number.isNaN(Date.parse(`${c['exp']}T00:00:00Z`))) fail('The code has no valid end date.')
  if (typeof c['iat'] !== 'string' || !DATE.test(c['iat'])) fail('The code has no valid issue date.')
  if (typeof c['kid'] !== 'string' || !/^[0-9a-f]{16}$/.test(c['kid'])) fail('The code has no key id.')
  return {
    v: 1, to: 'axiom', url: url!.origin, dataset: c['dataset'] as string, token: c['token'] as string, name: c['name'] as string,
    apps: c['apps'] as string[], exp: c['exp'] as string, iat: c['iat'] as string, kid: c['kid'] as string
  }
}

/** Makes a signed code. The private key is the JWK from generateSigningKey. */
export function makeCode(fields: Omit<DiagCode, 'v' | 'to' | 'kid'>, privateJwk: SigningJwk): string {
  const key = createPrivateKey({ key: privateJwk, format: 'jwk' } as Parameters<typeof createPrivateKey>[0])
  const payload = checkPayload({ v: 1, to: 'axiom', ...fields, kid: keyId(privateJwk.x) })
  const signed = `${CODE_PREFIX}.${b64url(JSON.stringify(payload))}`
  return `${signed}.${b64url(sign(null, Buffer.from(signed, 'ascii'), key))}`
}

/** The moment a code stops working: the end of its last day, UTC. */
export function expiresAt(code: DiagCode): number {
  return Date.parse(`${code.exp}T00:00:00Z`) + 24 * 3600_000
}

/**
 * Reads a pasted code: whitespace (line breaks from chat apps) is ignored, the signature must come
 * from one of the trusted public keys and cover the payload exactly as received, the app must be
 * listed and the end date not passed. Throws DiagCodeError with a plain-language reason.
 */
export function parseCode(text: string, opts: { trustedKeys: readonly string[]; app: string; now: number }): DiagCode {
  const code = text.replace(/\s+/g, '')
  const parts = code.split('.')
  if (parts.length !== 3 || parts[0] !== CODE_PREFIX) throw new DiagCodeError('This is not a diagnostics code (it starts with "diag1.").')
  const [, payloadPart, sigPart] = parts as [string, string, string]
  if (!/^[A-Za-z0-9_-]+$/.test(payloadPart) || !/^[A-Za-z0-9_-]+$/.test(sigPart)) throw new DiagCodeError('The code is damaged: check that it was copied completely.')

  const signed = Buffer.from(`${CODE_PREFIX}.${payloadPart}`, 'ascii')
  const sig = Buffer.from(sigPart, 'base64url')
  const trusted = opts.trustedKeys.some((pub) => {
    try {
      const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub }, format: 'jwk' })
      return sig.length === 64 && verify(null, signed, key, sig)
    } catch {
      return false
    }
  })
  if (!trusted) throw new DiagCodeError('This code was not made by the app\'s developer, or it was changed. It is not accepted.')

  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'))
  } catch {
    throw new DiagCodeError('The code is damaged: check that it was copied completely.')
  }
  const c = checkPayload(payload)
  if (!c.apps.includes(opts.app)) throw new DiagCodeError(`This code is for ${c.apps.join(', ')}, not for ${opts.app}.`)
  if (opts.now >= expiresAt(c)) throw new DiagCodeError(`This code ended on ${c.exp}. Ask for a new one.`)
  return c
}
