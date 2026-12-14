import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProfileSchema } from '../../src/shared/settings'
import {
  aliasFromModel,
  benchEngineArgs,
  buildBasaltConfig,
  importBasaltConfig,
  serializeConfig,
  starterProfiles
} from '../../src/main/profiles'

let n = 0
const ids = (): string => `p${++n}`

const pack = 'C:\\Apps\\basalt\\unbound-basalt-1.4\\Qwen4-35B-A3B-Unbound-NVFP4-PLE-Q8_0.basalt'

describe('buildBasaltConfig', () => {
  it("produces the config shape verified on Basalt 0.7.3 for the user's setup", () => {
    const profile = ProfileSchema.parse({
      id: 'a', name: 'Unbound', model: pack, alias: 'unbound', kv: 'nvfp4', maxContext: 524288,
      maxRunning: 8, vramReserveMib: 8192, conversationCacheMib: 8192, pleIo: 'direct', vision: 'dynamic', port: 8090
    })
    expect(buildBasaltConfig(profile)).toEqual({
      version: 2,
      engine: { 'vram-reserve-mib': 8192, 'conversation-cache-mib': 8192 },
      models: [{
        model: pack, alias: 'unbound', gpu: 0, kv: 'nvfp4', 'max-context': 524288, 'max-running': 8,
        'ple-io': 'direct', vision: 'dynamic'
      }],
      server: { host: '127.0.0.1', port: 8090 }
    })
  })

  it('leaves out unset options, listens on the network for lan, and passes extra flags through', () => {
    const profile = ProfileSchema.parse({ id: 'a', name: 'x', model: pack, alias: 'x', lan: true, idleUnloadS: 600, extra: { spec: 0, 'mtp-window': 16384 } })
    const cfg = buildBasaltConfig(profile)
    expect(cfg['engine']).toBeUndefined()
    expect(cfg['server']).toEqual({ host: '0.0.0.0', port: 8090 })
    expect((cfg['models'] as object[])[0]).toMatchObject({ 'idle-unload': 600, spec: 0, 'mtp-window': 16384 })
  })

  it('serializes without a byte-order mark', () => {
    const text = serializeConfig({ version: 2 })
    expect(text.charCodeAt(0)).toBe('{'.charCodeAt(0))
    expect(text.endsWith('\n')).toBe(true)
  })
})

describe('benchEngineArgs', () => {
  it('turns a profile into engine flags, switches without a value', () => {
    const p = ProfileSchema.parse({ id: 'a', name: 'x', model: pack, alias: 'x', kv: 'int8', maxContext: 262144, vramReserveMib: 1024, pleIo: 'ram', extra: { 'no-prompt-skip': true, spec: 0, off: false } })
    expect(benchEngineArgs(p)).toEqual(['--kv', 'int8', '--max-context', '262144', '--ple-io', 'ram', '--vram-reserve-mib', '1024', '--no-prompt-skip', '--spec', '0'])
  })
})

describe('importBasaltConfig', () => {
  it("reads the user's basalt_config.json, resolving the model path against the config folder", () => {
    const raw = {
      version: 2,
      engine: { 'vram-reserve-mib': 8192, 'conversation-cache-mib': 8192 },
      models: [{ model: 'unbound-basalt-1.4/Qwen4.basalt', alias: 'unbound', gpu: 0, kv: 'nvfp4', 'max-context': 524288, 'max-running': 8, 'ple-io': 'direct', vision: 'dynamic' }],
      server: { host: '127.0.0.1', port: 8090 }
    }
    const [p] = importBasaltConfig(raw, 'C:\\Apps\\basalt', ids, 'basalt_config')
    expect(p).toMatchObject({
      name: 'basalt_config', model: resolve('C:\\Apps\\basalt', 'unbound-basalt-1.4/Qwen4.basalt'), alias: 'unbound', kv: 'nvfp4',
      maxContext: 524288, maxRunning: 8, vramReserveMib: 8192, conversationCacheMib: 8192, pleIo: 'direct', vision: 'dynamic',
      port: 8090, lan: false, extra: {}
    })
  })

  it('keeps unknown keys as extra flags and lets an entry override the engine block', () => {
    const raw = { version: 2, engine: { 'vram-reserve-mib': 500, spec: 4 }, models: [{ model: 'C:\\m.basalt', 'vram-reserve-mib': 700, 'mtp-window': 0 }] }
    const [p] = importBasaltConfig(raw, 'C:\\x', ids, 'n')
    expect(p?.vramReserveMib).toBe(700)
    expect(p?.extra).toEqual({ spec: 4, 'mtp-window': 0 })
    expect(p?.alias).toBe('m')
  })

  it('names one profile per entry and refuses version 1', () => {
    const raw = { version: 2, models: [{ model: join('C:\\', 'a.basalt') }, { model: join('C:\\', 'b.basalt') }] }
    expect(importBasaltConfig(raw, 'C:\\', ids, 'cfg').map((p) => p.name)).toEqual(['cfg · a', 'cfg · b'])
    expect(() => importBasaltConfig({ version: 1, models: [] }, 'C:\\', ids, 'x')).toThrow(/version 1/)
  })
})

describe('starters and aliases', () => {
  it('makes a full-speed and a gaming profile for a pack', () => {
    const [full, gaming] = starterProfiles(pack, ids)
    expect(full).toMatchObject({ kv: 'nvfp4', maxContext: 524288, maxRunning: 8, vramReserveMib: 1024, pleIo: 'direct' })
    expect(gaming).toMatchObject({ maxContext: 131072, maxRunning: 4, vramReserveMib: 12288 })
    expect(full?.id).not.toBe(gaming?.id)
  })

  it('derives an API-safe alias from a file name', () => {
    expect(aliasFromModel(pack)).toBe('qwen4-35b-a3b-unbound-nvfp4-ple-q8_0')
    expect(aliasFromModel('C:\\x\\My Model (v2).basalt')).toBe('my-model-v2')
  })
})
