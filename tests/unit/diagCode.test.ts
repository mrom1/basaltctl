import { describe, expect, it } from 'vitest'
import { DiagCodeError, generateSigningKey, keyId, makeCode, parseCode } from '../../src/main/diag/code'

const key = generateSigningKey()
const other = generateSigningKey()
const NOW = Date.parse('2026-12-14T12:00:00Z')
const fields = {
  url: 'https://eu-central-1.aws.edge.axiom.co', dataset: 'basaltctl-logs', token: 'xaat-0123456789abcdef', name: 'alex',
  apps: ['basaltctl'], exp: '2026-12-31', iat: '2026-12-14'
}
const opts = { trustedKeys: [key.publicKey], app: 'basaltctl', now: NOW }
const parts = (code: string): [string, string, string] => code.split('.') as [string, string, string]
const payloadOf = (code: string): Record<string, unknown> => JSON.parse(Buffer.from(parts(code)[1], 'base64url').toString('utf8'))
const withPayload = (code: string, p: unknown): string => `diag1.${Buffer.from(JSON.stringify(p)).toString('base64url')}.${parts(code)[2]}`

describe('diagnostics codes', () => {
  it('reads back what was signed', () => {
    const code = makeCode(fields, key.privateJwk)
    expect(parseCode(code, opts)).toEqual({ v: 1, to: 'axiom', ...fields, kid: keyId(key.publicKey) })
  })

  it('ignores line breaks and spaces a chat app adds', () => {
    const code = makeCode(fields, key.privateJwk)
    const wrapped = `  ${code.slice(0, 50)}\n${code.slice(50, 120)} \r\n${code.slice(120)}\n`
    expect(parseCode(wrapped, opts).name).toBe('alex')
  })

  it('refuses a code signed with another key', () => {
    const code = makeCode(fields, other.privateJwk)
    expect(() => parseCode(code, opts)).toThrow(/not made by the app's developer/)
  })

  it('accepts any of several trusted keys (key change)', () => {
    const code = makeCode(fields, other.privateJwk)
    expect(parseCode(code, { ...opts, trustedKeys: [key.publicKey, other.publicKey] }).name).toBe('alex')
  })

  it('refuses a changed payload: another address, dataset or name', () => {
    const code = makeCode(fields, key.privateJwk)
    for (const change of [{ url: 'https://evil.example.com' }, { dataset: 'other' }, { name: 'mallory' }, { exp: '2099-01-01' }, { apps: ['basaltctl', 'x'] }]) {
      expect(() => parseCode(withPayload(code, { ...payloadOf(code), ...change }), opts)).toThrow(DiagCodeError)
    }
  })

  it('refuses the same JSON encoded differently (the signature covers the exact bytes)', () => {
    const code = makeCode(fields, key.privateJwk)
    const p = payloadOf(code)
    const reordered = `diag1.${Buffer.from(JSON.stringify(p, null, 1)).toString('base64url')}.${parts(code)[2]}`
    expect(() => parseCode(reordered, opts)).toThrow(/not made by the app's developer/)
  })

  it('refuses a truncated or damaged code', () => {
    const code = makeCode(fields, key.privateJwk)
    expect(() => parseCode(code.slice(0, -5), opts)).toThrow(DiagCodeError)
    expect(() => parseCode(code.replace('.', '!'), opts)).toThrow(DiagCodeError)
    expect(() => parseCode('hello', opts)).toThrow(/not a diagnostics code/)
    expect(() => parseCode('diag1.a.b.c', opts)).toThrow(/not a diagnostics code/)
  })

  it('works through its last day and not after', () => {
    const code = makeCode(fields, key.privateJwk)
    expect(parseCode(code, { ...opts, now: Date.parse('2026-12-31T23:59:59Z') }).exp).toBe('2026-12-31')
    expect(() => parseCode(code, { ...opts, now: Date.parse('2027-01-01T00:00:00Z') })).toThrow(/ended on 2026-12-31/)
  })

  it('works only in the apps it names', () => {
    const code = makeCode(fields, key.privateJwk)
    expect(() => parseCode(code, { ...opts, app: 'otherapp' })).toThrow(/for basaltctl, not for otherapp/)
  })

  it('cannot even be made for an address outside axiom.co, plain http, or a non-ingest-looking token', () => {
    for (const url of ['https://evil.example.com', 'http://api.axiom.co', 'https://axiom.co.evil.com', 'https://user:pw@api.axiom.co']) {
      expect(() => makeCode({ ...fields, url }, key.privateJwk)).toThrow(DiagCodeError)
    }
    expect(() => makeCode({ ...fields, token: 'not-a-token' }, key.privateJwk)).toThrow(/ingest token/)
  })

  it('keeps only the origin of the address', () => {
    const code = makeCode({ ...fields, url: 'https://eu-central-1.aws.edge.axiom.co/some/path' }, key.privateJwk)
    expect(parseCode(code, opts).url).toBe('https://eu-central-1.aws.edge.axiom.co')
  })
})
