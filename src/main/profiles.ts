import { basename, isAbsolute, join, resolve } from 'node:path'
import { ProfileSchema, type Profile } from '@shared/settings'

type Json = string | number | boolean

/**
 * Extra flags that are server options in Basalt's config, not model settings: they go under `server`, where
 * Basalt takes them (docs/configuration/index.md, "Where": server). Everything else goes in the model entry.
 */
const SERVER_OPTIONS = new Set([
  'thinking-temperature', 'more-samplers', 'gbnf-grammar', 'tfs', 'typical', 'top-a', 'xtc-threshold', 'xtc-probability',
  'dynatemp-min', 'dynatemp-max', 'dynatemp-exponent', 'smoothing-factor', 'smoothing-curve', 'session-headers',
  'force-call-on-reopen', 'debug', 'request-lines'
])

/** Where a profile's Basalt config is written. Stable per profile, because Basalt keeps its
 *  lifetime token totals in `<config>.totals.json` next to the config. */
export function configPathFor(basaltDir: string, profileId: string): string {
  return join(basaltDir, 'basaltctl', `${profileId}.json`)
}

export function apiKeyFileFor(basaltDir: string, profileId: string): string {
  return join(basaltDir, 'basaltctl', `${profileId}.key`)
}

/**
 * The Basalt v2 config for one profile. One profile per file: Basalt refuses two entries that
 * share a pack ("two entries sharing a cache directory"), and profiles of one pack are common.
 * VRAM reserve and conversation cache go in the `engine` block, the thinking temperature in `server`,
 * the rest in the model entry: the shape verified on Basalt 0.7.3 and, with sampling, by 0.8.0's config check.
 */
export function buildBasaltConfig(profile: Profile): Record<string, unknown> {
  const engine: Record<string, Json> = {}
  if (profile.vramReserveMib !== null) engine['vram-reserve-mib'] = profile.vramReserveMib
  if (profile.conversationCacheMib) engine['conversation-cache-mib'] = profile.conversationCacheMib

  const entry: Record<string, Json> = {
    model: profile.model,
    alias: profile.alias,
    gpu: profile.gpu,
    kv: profile.kv,
    'max-context': profile.maxContext,
    'max-running': profile.maxRunning,
    vision: profile.vision
  }
  if (profile.pleIo !== 'none') entry['ple-io'] = profile.pleIo
  if (profile.idleUnloadS !== null) entry['idle-unload'] = profile.idleUnloadS
  // Sampling defaults and the thinking defaults are model settings; only the thinking temperature is a server
  // option (Basalt 0.8's config check refuses each in the other place).
  const s = profile.sampling
  const sampling: [string, number | null][] = [
    ['temperature', s.temperature], ['top-p', s.topP], ['top-k', s.topK], ['min-p', s.minP], ['repetition-penalty', s.repetitionPenalty]
  ]
  for (const [key, value] of sampling) if (value !== null) entry[key] = value
  if (profile.reasoningEffort !== null) entry['reasoning-effort'] = profile.reasoningEffort
  if (profile.reasoningBudgetTokens) entry['reasoning-budget-tokens'] = profile.reasoningBudgetTokens
  const server: Record<string, Json> = { host: profile.lan ? '0.0.0.0' : '127.0.0.1', port: profile.port }
  if (s.thinkingTemperature !== null) server['thinking-temperature'] = s.thinkingTemperature
  for (const [key, value] of Object.entries(profile.extra)) (SERVER_OPTIONS.has(key) ? server : entry)[key] = value

  return {
    version: 2,
    ...(Object.keys(engine).length ? { engine } : {}),
    models: [entry],
    server
  }
}

/** The config as Basalt reads it: UTF-8 without a byte-order mark (Basalt rejects one). */
export function serializeConfig(config: Record<string, unknown>): string {
  return `${JSON.stringify(config, null, 2)}\n`
}

/** Engine flags for `basalt-bench`, which takes the engine's own command-line flags. */
export function benchEngineArgs(profile: Profile): string[] {
  const args = ['--kv', profile.kv, '--max-context', String(profile.maxContext)]
  if (profile.pleIo !== 'none') args.push('--ple-io', profile.pleIo)
  if (profile.vramReserveMib !== null) args.push('--vram-reserve-mib', String(profile.vramReserveMib))
  for (const [key, value] of Object.entries(profile.extra)) {
    // Server options are the server's, not the engine's: basalt-bench would refuse them.
    if (SERVER_OPTIONS.has(key)) continue
    if (value === true) args.push(`--${key}`)
    else if (value !== false) args.push(`--${key}`, String(value))
  }
  return args
}

export function aliasFromModel(modelPath: string): string {
  const stem = basename(modelPath).replace(/\.basalt$/i, '')
  const alias = stem.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return alias || 'model'
}

/**
 * Two starting points for a pack: "Full speed" and "Shared GPU" (room left for other programs on
 * the GPU). Values come from benchmarks of the
 * Qwen4-35B-A3B pack on an RTX 5090 (docs/verified.md): the VRAM reserve barely changes
 * speed, nvfp4 KV is a little faster and half the memory, and 8 slots cost a lone request 5-10%.
 */
export function starterProfiles(modelPath: string, newId: () => string): Profile[] {
  const alias = aliasFromModel(modelPath)
  const short = basename(modelPath).replace(/\.basalt$/i, '')
  return [
    ProfileSchema.parse({
      id: newId(),
      name: `${short} · Full speed`,
      model: modelPath,
      alias,
      kv: 'nvfp4',
      maxContext: 524_288,
      maxRunning: 8,
      vramReserveMib: 1024,
      conversationCacheMib: 8192,
      pleIo: 'direct',
      vision: 'dynamic'
    }),
    ProfileSchema.parse({
      id: newId(),
      name: `${short} · Shared GPU`,
      model: modelPath,
      alias,
      kv: 'nvfp4',
      maxContext: 131_072,
      maxRunning: 4,
      vramReserveMib: 12_288,
      conversationCacheMib: 4096,
      pleIo: 'direct',
      vision: 'off'
    })
  ]
}

const ENTRY_KNOWN = new Set([
  'model', 'alias', 'gpu', 'kv', 'max-context', 'max-running', 'ple-io', 'vision', 'idle-unload', 'vram-reserve-mib', 'conversation-cache-mib',
  'temperature', 'top-p', 'top-k', 'min-p', 'repetition-penalty', 'reasoning-effort', 'reasoning-budget-tokens'
])

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

/**
 * Profiles from an existing Basalt v2 config, one per model entry. Paths in a Basalt config are
 * relative to the config file. The engine block applies to every entry; an entry's own value wins.
 * Keys basaltctl has no field for are kept in `extra`.
 */
export function importBasaltConfig(raw: unknown, configDir: string, newId: () => string, nameHint: string): Profile[] {
  if (typeof raw !== 'object' || raw === null) throw new Error('not a JSON object')
  const cfg = raw as Record<string, unknown>
  if (cfg['version'] !== 2) throw new Error(`config version ${String(cfg['version'])}; only version 2 is read`)
  const models = cfg['models']
  if (!Array.isArray(models) || models.length === 0) throw new Error('no "models" list')
  const engine = (typeof cfg['engine'] === 'object' && cfg['engine'] !== null ? cfg['engine'] : {}) as Record<string, unknown>
  const server = (typeof cfg['server'] === 'object' && cfg['server'] !== null ? cfg['server'] : {}) as Record<string, unknown>

  return models.map((m, i) => {
    if (typeof m !== 'object' || m === null) throw new Error(`models[${i}] is not an object`)
    const e = { ...engine, ...(m as Record<string, unknown>) }
    const model = String(e['model'] ?? '')
    if (!model) throw new Error(`models[${i}] has no "model"`)
    const modelPath = isAbsolute(model) ? model : resolve(configDir, model)

    const extra: Record<string, Json> = {}
    for (const [key, value] of Object.entries(e)) {
      if (ENTRY_KNOWN.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') extra[key] = value
    }

    // Server options other than host and port (the thinking temperature has its own field) stay with the profile too.
    for (const [key, value] of Object.entries(server)) {
      if (!SERVER_OPTIONS.has(key) || key === 'thinking-temperature') continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') extra[key] = value
    }

    const alias = typeof e['alias'] === 'string' ? e['alias'] : aliasFromModel(modelPath)
    return ProfileSchema.parse({
      id: newId(),
      name: models.length > 1 ? `${nameHint} · ${alias}` : nameHint,
      model: modelPath,
      alias,
      gpu: num(e['gpu']) ?? 0,
      kv: e['kv'] ?? undefined,
      maxContext: num(e['max-context']),
      maxRunning: num(e['max-running']),
      vramReserveMib: num(e['vram-reserve-mib']) ?? null,
      conversationCacheMib: num(e['conversation-cache-mib']) ?? null,
      pleIo: e['ple-io'] ?? undefined,
      vision: e['vision'] ?? undefined,
      idleUnloadS: num(e['idle-unload']) ?? null,
      port: num(server['port']),
      lan: server['host'] === '0.0.0.0',
      sampling: {
        temperature: num(e['temperature']) ?? null, topP: num(e['top-p']) ?? null, topK: num(e['top-k']) ?? null, minP: num(e['min-p']) ?? null,
        repetitionPenalty: num(e['repetition-penalty']) ?? null, thinkingTemperature: num(server['thinking-temperature']) ?? null
      },
      reasoningEffort: e['reasoning-effort'] ?? null,
      reasoningBudgetTokens: num(e['reasoning-budget-tokens']) || null,
      extra
    })
  })
}
