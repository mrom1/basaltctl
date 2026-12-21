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

const pack = 'D:\\Tools\\basalt\\models\\Qwen4-35B-A3B-NVFP4-PLE-Q8_0.basalt'

describe('buildBasaltConfig', () => {
  it("produces the config shape verified on Basalt 0.7.3", () => {
    const profile = ProfileSchema.parse({
      id: 'a', name: 'Qwen4', model: pack, alias: 'qwen4', kv: 'nvfp4', maxContext: 524288,
      maxRunning: 8, vramReserveMib: 8192, conversationCacheMib: 8192, pleIo: 'direct', vision: 'dynamic', port: 8090
    })
    expect(buildBasaltConfig(profile)).toEqual({
      version: 2,
      engine: { 'vram-reserve-mib': 8192, 'conversation-cache-mib': 8192 },
      models: [{
        model: pack, alias: 'qwen4', gpu: 0, kv: 'nvfp4', 'max-context': 524288, 'max-running': 8,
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

  it('omits PLE I/O when disabled', () => {
    const profile = ProfileSchema.parse({ id: 'a', name: 'x', model: pack, alias: 'x', pleIo: 'none' })
    expect((buildBasaltConfig(profile)['models'] as Record<string, unknown>[])[0]).not.toHaveProperty('ple-io')
    expect(benchEngineArgs(profile)).not.toContain('--ple-io')
  })

  it('puts sampling and thinking defaults where Basalt 0.8 takes them: the entry, and the thinking temperature under server', () => {
    const profile = ProfileSchema.parse({
      id: 'a', name: 'x', model: pack, alias: 'x', reasoningEffort: 'low', reasoningBudgetTokens: 4096,
      sampling: { temperature: 0.7, topK: 40, minP: 0.05, thinkingTemperature: 0.6 }, extra: { 'more-samplers': 'on', spec: 0 }
    })
    const cfg = buildBasaltConfig(profile)
    expect((cfg['models'] as object[])[0]).toMatchObject({ temperature: 0.7, 'top-k': 40, 'min-p': 0.05, 'reasoning-effort': 'low', 'reasoning-budget-tokens': 4096, spec: 0 })
    expect((cfg['models'] as Record<string, unknown>[])[0]).not.toHaveProperty('top-p')
    expect((cfg['models'] as Record<string, unknown>[])[0]).not.toHaveProperty('more-samplers')
    expect(cfg['server']).toEqual({ host: '127.0.0.1', port: 8090, 'thinking-temperature': 0.6, 'more-samplers': 'on' })
    expect(benchEngineArgs(profile)).not.toContain('--more-samplers')
  })

  it('reads a profile saved before sampling existed with the model defaults', () => {
    const profile = ProfileSchema.parse({ id: 'a', name: 'x', model: pack, alias: 'x' })
    expect(profile.sampling).toEqual({ temperature: null, topP: null, topK: null, minP: null, repetitionPenalty: null, thinkingTemperature: null })
    expect(profile.reasoningEffort).toBeNull()
    const entry = (buildBasaltConfig(profile)['models'] as Record<string, unknown>[])[0]
    expect(Object.keys(entry ?? {})).not.toContain('temperature')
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
  it("reads an existing basalt_config.json, resolving the model path against the config folder", () => {
    const raw = {
      version: 2,
      engine: { 'vram-reserve-mib': 8192, 'conversation-cache-mib': 8192 },
      models: [{ model: 'models/Qwen4.basalt', alias: 'qwen4', gpu: 0, kv: 'nvfp4', 'max-context': 524288, 'max-running': 8, 'ple-io': 'direct', vision: 'dynamic' }],
      server: { host: '127.0.0.1', port: 8090 }
    }
    const [p] = importBasaltConfig(raw, 'D:\\Tools\\basalt', ids, 'basalt_config')
    expect(p).toMatchObject({
      name: 'basalt_config', model: resolve('D:\\Tools\\basalt', 'models/Qwen4.basalt'), alias: 'qwen4', kv: 'nvfp4',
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

  it('reads sampling, thinking and server options into their own fields, and back the same way', () => {
    const raw = {
      version: 2,
      models: [{ model: 'C:\\m.basalt', temperature: 0.7, 'top-p': 0.9, 'reasoning-effort': 'none', 'reasoning-budget-tokens': 2048 }],
      server: { port: 8091, 'thinking-temperature': 0.5, 'more-samplers': 'on' }
    }
    const [p] = importBasaltConfig(raw, 'C:\\x', ids, 'n')
    expect(p?.sampling).toMatchObject({ temperature: 0.7, topP: 0.9, thinkingTemperature: 0.5 })
    expect(p).toMatchObject({ reasoningEffort: 'none', reasoningBudgetTokens: 2048, extra: { 'more-samplers': 'on' } })
    const cfg = buildBasaltConfig(p as NonNullable<typeof p>)
    expect(cfg['server']).toEqual({ host: '127.0.0.1', port: 8091, 'thinking-temperature': 0.5, 'more-samplers': 'on' })
  })

  it('names one profile per entry and refuses version 1', () => {
    const raw = { version: 2, models: [{ model: join('C:\\', 'a.basalt') }, { model: join('C:\\', 'b.basalt') }] }
    expect(importBasaltConfig(raw, 'C:\\', ids, 'cfg').map((p) => p.name)).toEqual(['cfg · a', 'cfg · b'])
    expect(() => importBasaltConfig({ version: 1, models: [] }, 'C:\\', ids, 'x')).toThrow(/version 1/)
  })
})

describe('starters and aliases', () => {
  it('makes a full-speed and a shared-GPU profile for a pack', () => {
    const [full, shared] = starterProfiles(pack, ids)
    expect(full).toMatchObject({ kv: 'nvfp4', maxContext: 524288, maxRunning: 8, vramReserveMib: 1024, pleIo: 'direct' })
    expect(shared).toMatchObject({ maxContext: 131072, maxRunning: 4, vramReserveMib: 12288 })
    expect(full?.id).not.toBe(shared?.id)
  })

  it('derives an API-safe alias from a file name', () => {
    expect(aliasFromModel(pack)).toBe('qwen4-35b-a3b-nvfp4-ple-q8_0')
    expect(aliasFromModel('C:\\x\\My Model (v2).basalt')).toBe('my-model-v2')
  })
})
