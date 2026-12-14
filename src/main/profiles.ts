import { basename, isAbsolute, join, resolve } from 'node:path'
import { ProfileSchema, type Profile } from '@shared/settings'

type Json = string | number | boolean

/** Where a profile's Basalt config is written. Stable per profile, because Basalt keeps its
 *  lifetime token totals in `<config>.totals.json` next to the config. */
export function configPathFor(basaltDir: string, profileId: string): string {
  return join(basaltDir, 'basaltdeck', `${profileId}.json`)
}

export function apiKeyFileFor(basaltDir: string, profileId: string): string {
  return join(basaltDir, 'basaltdeck', `${profileId}.key`)
}

/**
 * The Basalt v2 config for one profile. One profile per file: Basalt refuses two entries that
 * share a pack ("two entries sharing a cache directory"), and profiles of one pack are common.
 * VRAM reserve and conversation cache go in the `engine` block, the rest in the model entry,
 * the shape verified on Basalt 0.7.3.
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
    'ple-io': profile.pleIo,
    vision: profile.vision
  }
  if (profile.idleUnloadS !== null) entry['idle-unload'] = profile.idleUnloadS
  for (const [key, value] of Object.entries(profile.extra)) entry[key] = value

  return {
    version: 2,
    ...(Object.keys(engine).length ? { engine } : {}),
    models: [entry],
    server: { host: profile.lan ? '0.0.0.0' : '127.0.0.1', port: profile.port }
  }
}

/** The config as Basalt reads it: UTF-8 without a byte-order mark (Basalt rejects one). */
export function serializeConfig(config: Record<string, unknown>): string {
  return `${JSON.stringify(config, null, 2)}\n`
}

/** Engine flags for `basalt-bench`, which takes the engine's own command-line flags. */
export function benchEngineArgs(profile: Profile): string[] {
  const args = ['--kv', profile.kv, '--max-context', String(profile.maxContext), '--ple-io', profile.pleIo]
  if (profile.vramReserveMib !== null) args.push('--vram-reserve-mib', String(profile.vramReserveMib))
  for (const [key, value] of Object.entries(profile.extra)) {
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
 * Two starting points for a pack: "Full speed" and "Shared GPU" (room left for a game or Unreal
 * running beside it). Values come from benchmarks of the
 * Qwen4-35B-A3B Unbound pack on an RTX 5090 (docs/verified.md): the VRAM reserve barely changes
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

const ENTRY_KNOWN = new Set(['model', 'alias', 'gpu', 'kv', 'max-context', 'max-running', 'ple-io', 'vision', 'idle-unload', 'vram-reserve-mib', 'conversation-cache-mib'])

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

/**
 * Profiles from an existing Basalt v2 config, one per model entry. Paths in a Basalt config are
 * relative to the config file. The engine block applies to every entry; an entry's own value wins.
 * Keys BasaltDeck has no field for are kept in `extra`.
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
      extra
    })
  })
}
