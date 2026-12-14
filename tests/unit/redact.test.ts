import { describe, expect, it } from 'vitest'
import { MAX_LINE, redactText, redactValue } from '../../src/main/diag/redact'

const ctx = { home: 'C:\\Users\\alex', secrets: ['bctl-SuperSecretLanKey12345'] }
const r = (s: string): string => redactText(s, ctx)

describe('log filter', () => {
  it('replaces the own profile folder in every spelling', () => {
    expect(r('model C:\\Users\\alex\\models\\x.basalt')).toBe('model %USERPROFILE%\\models\\x.basalt')
    expect(r('c:/users/ALEX/Downloads/f')).toBe('%USERPROFILE%/Downloads/f')
    expect(r('{"path":"C:\\\\Users\\\\alex\\\\x"}')).toBe('{"path":"%USERPROFILE%\\\\x"}')
  })

  it('hides other users\' folder names but keeps Public', () => {
    expect(r('D:\\Users\\bob\\x and C:\\Users\\Public\\y')).toBe('D:\\Users\\[user]\\x and C:\\Users\\Public\\y')
  })

  it('removes known secrets and anything shaped like a token', () => {
    expect(r('key bctl-SuperSecretLanKey12345 used')).toBe('key [secret] used')
    expect(r('hf token hf_abcdefghijklmnopqrstu1234')).toBe('hf token hf_[removed]')
    expect(r('Authorization: Bearer xaat-1234-5678-abcd')).not.toMatch(/xaat-1234/)
    expect(r('GET /x?token=abc123def456&b=1')).toBe('GET /x?token=[removed]&b=1')
    expect(r('api_key = "s3cr3t-value-here"')).toBe('api_key = "[removed]"')
    expect(r('ghp_0123456789abcdefABCDEF and sk-0123456789abcdefgh')).toBe('gh_[removed] and sk-[removed]')
  })

  it('leaves token counts alone', () => {
    const line = '[server] request prompt 812 cached 0 output 96 prompt_read 3 ms total 812 ms prefill 2120.4 tok/s max_tokens=4096 prompt_tokens=812'
    expect(r(line)).toBe(line)
  })

  it('cuts the message start Basalt prints with --debug', () => {
    const line = "[server] req chat: msgs=3 tools=0 max_tokens_raw=None/None max_new=4096 thinking=True stream=True prompt_tokens=120 last='user':'my private question about'"
    expect(r(line)).toBe("[server] req chat: msgs=3 tools=0 max_tokens_raw=None/None max_new=4096 thinking=True stream=True prompt_tokens=120 last=[removed]")
  })

  it('removes e-mail and network addresses, keeps loopback', () => {
    expect(r('mail a.b@example.org from 192.168.1.20 to 127.0.0.1:8090 on 0.0.0.0')).toBe('mail [email] from [ip] to 127.0.0.1:8090 on 0.0.0.0')
  })

  it('cuts long lines', () => {
    const out = r('x'.repeat(MAX_LINE + 500))
    expect(out.length).toBeLessThan(MAX_LINE + 40)
    expect(out).toMatch(/500 characters cut/)
  })

  it('filters every string in a value, line by line', () => {
    const v = redactValue({ a: 'C:\\Users\\alex\\x', b: ['hf_abcdefghijklmnopqrstuvwx'], n: 3, long: `${'y'.repeat(MAX_LINE + 10)}\nshort` }, ctx)
    expect(v.a).toBe('%USERPROFILE%\\x')
    expect(v.b).toEqual(['hf_[removed]'])
    expect(v.n).toBe(3)
    expect(v.long.split('\n')[1]).toBe('short')
  })
})
