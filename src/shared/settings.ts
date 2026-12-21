import { z } from 'zod'
import { DEFAULT_COMPARE_MODELS } from './apiPricing'

// Loose objects keep keys this version does not know, so a settings file written by a newer
// basaltctl survives being opened and saved by an older one. Every field has a default, so an
// older file gains new fields on load.

export const KV_FORMATS = ['fp16', 'int8', 'nvfp4', 'q4_0', 'k8v4', 'k8v5'] as const
export const PLE_IO = ['none', 'direct', 'ram'] as const
export const VISION_MODES = ['off', 'dynamic', 'cpu'] as const

const engineValue = z.union([z.string(), z.number(), z.boolean()])

/** Basalt's effort levels for `reasoning-effort`; `none` is thinking off. Which ones a model has comes from its template. */
export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * Default sampling for requests that leave a field out (a client's own value wins). Null: the model file's
 * default, else Basalt's. Ranges are Basalt's (docs/configuration/sampling.md).
 */
export const SamplingSchema = z.looseObject({
  temperature: z.number().min(0).nullable().default(null),
  topP: z.number().gt(0).max(1).nullable().default(null),
  topK: z.number().int().min(-1).nullable().default(null),
  minP: z.number().min(0).max(1).nullable().default(null),
  repetitionPenalty: z.number().gt(0).nullable().default(null),
  /** The thinking block's temperature; `temperature` applies after it. A server option in Basalt's config. */
  thinkingTemperature: z.number().min(0).nullable().default(null)
})
export type Sampling = z.infer<typeof SamplingSchema>
export const NO_SAMPLING: Sampling = { temperature: null, topP: null, topK: null, minP: null, repetitionPenalty: null, thinkingTemperature: null }

export const ProfileSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().trim().min(1, 'name is empty'),
  /** Absolute path of the .basalt pack. */
  model: z.string().min(1, 'no model file'),
  /** The model name the API reports and clients send. */
  alias: z.string().trim().regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, dot, dash, underscore only'),
  gpu: z.number().int().min(0).default(0),
  kv: z.enum(KV_FORMATS).default('int8'),
  maxContext: z.number().int().min(1024).max(1_048_576).default(8192),
  maxRunning: z.number().int().min(1).max(64).default(1),
  /** null: the model's own default reserve. */
  vramReserveMib: z.number().int().min(0).nullable().default(null),
  /** null or 0: off. */
  conversationCacheMib: z.number().int().min(0).nullable().default(null),
  pleIo: z.enum(PLE_IO).default('direct'),
  vision: z.enum(VISION_MODES).default('off'),
  /** Unload after this many idle seconds; null: never. */
  idleUnloadS: z.number().int().min(1).nullable().default(null),
  port: z.number().int().min(1).max(65535).default(8090),
  /** Listen on the network (0.0.0.0) with the API key from settings. */
  lan: z.boolean().default(false),
  sampling: SamplingSchema.default({ ...NO_SAMPLING }),
  /** Effort for requests that name none; null: the template's default. `none` turns thinking off by default. */
  reasoningEffort: z.enum(REASONING_EFFORTS).nullable().default(null),
  /** Thinking budget in tokens for requests that name none; null or 0: no budget. */
  reasoningBudgetTokens: z.number().int().min(0).nullable().default(null),
  /** Further engine flags for the model entry, by name without dashes (Basalt's config keys). */
  extra: z.record(z.string(), engineValue).default({})
})
export type Profile = z.infer<typeof ProfileSchema>

export const EnergyHourSchema = z.object({
  /** Local hour, "YYYY-MM-DDTHH". */
  hour: z.string(),
  /** GPU energy while Basalt ran, Wh. */
  gpuWh: z.number(),
  /** CPU package energy while Basalt ran, Wh, from the sensor service; 0 when not measured. */
  cpuWh: z.number().default(0),
  /** Seconds of `seconds` that had a CPU reading. */
  cpuSeconds: z.number().default(0),
  /** Seconds Basalt ran in this hour. */
  seconds: z.number(),
  /** Seconds with at least one request running. */
  busySeconds: z.number().default(0),
  promptTokens: z.number(),
  /** Of promptTokens, those Basalt served from its cache (its `reused` total). */
  cachedTokens: z.number().default(0),
  outputTokens: z.number(),
  requests: z.number(),
  /** The prompt tokens of this hour are split into new and cached (false for history from before). */
  cacheTracked: z.boolean().default(false)
})
export type EnergyHour = z.infer<typeof EnergyHourSchema>

export const BenchResultSchema = z.object({
  id: z.string(),
  profileId: z.string(),
  profileName: z.string(),
  at: z.string(),
  basaltVersion: z.string().nullable(),
  /** test name ("pp16384", "tg conv", ...) to tokens/s. */
  rates: z.record(z.string(), z.number()),
  args: z.array(z.string())
})
export type BenchResult = z.infer<typeof BenchResultSchema>

/** A model download from Hugging Face, as the user started it. */
export const MeasuredSchema = z.object({
  /** VRAM Basalt took on the card, MiB. */
  vramMib: z.number(),
  /** RAM of Basalt's processes (working set), MiB. */
  ramMib: z.number(),
  /** The card's and the PC's totals then, MiB, to show the figures against. */
  vramTotalMib: z.number(),
  ramTotalMib: z.number(),
  /** Epoch ms. */
  at: z.number()
})
export type Measured = z.infer<typeof MeasuredSchema>

export const PendingDownloadSchema = z.object({
  repo: z.string(),
  /** The commit it is pinned to. */
  revision: z.string(),
  gated: z.boolean(),
  pack: z.object({ path: z.string(), bytes: z.number(), sha256: z.string() }),
  destDir: z.string(),
  addStarterProfiles: z.boolean()
})
export type PendingDownload = z.infer<typeof PendingDownloadSchema>

export const SettingsSchema = z.looseObject({
  version: z.literal(1),
  /** Folder of the extracted Basalt release (holds bin\basalt.exe), or null until chosen. */
  basaltDir: z.string().nullable().default(null),
  profiles: z.array(ProfileSchema).default([]),
  activeProfileId: z.string().nullable().default(null),
  energy: z
    .looseObject({
      pricePerKwh: z.number().min(0).default(0.3),
      currency: z.string().default('€'),
      /** API prices per million tokens, to show what the same work would cost there. */
      apiInputPerM: z.number().min(0).default(3),
      apiOutputPerM: z.number().min(0).default(15),
      /** ISO 4217 code of the local currency. */
      currencyCode: z.string().default('EUR'),
      /** Local currency per 1 USD; 1 when currencyCode is USD. */
      usdRate: z.number().positive().default(0.93),
      /** Date of the fetched rate, 'YYYY-MM-DD'; null when typed by hand. */
      usdRateDate: z.string().nullable().default(null),
      /** The user confirmed the prices once. */
      configured: z.boolean().default(false),
      /** OpenRouter model ids to compare. */
      compareModels: z.array(z.string()).default([...DEFAULT_COMPARE_MODELS])
    })
    .default({ pricePerKwh: 0.3, currency: '€', apiInputPerM: 3, apiOutputPerM: 15, currencyCode: 'EUR', usdRate: 0.93, usdRateDate: null, configured: false, compareModels: [...DEFAULT_COMPARE_MODELS] }),
  energyHours: z.array(EnergyHourSchema).default([]),
  app: z
    .looseObject({
      closeToTray: z.boolean().default(false),
      /** Restart Basalt when it exits on its own after it was ready. */
      watchdog: z.boolean().default(true),
      /** Start the active profile when basaltctl starts. */
      autoStart: z.boolean().default(false),
      /** The setup guide was finished or skipped; it opens by itself only before that. */
      setupDone: z.boolean().default(false),
      /** The tour was shown once. */
      tourDone: z.boolean().default(false),
      /** Look for a newer basaltctl on GitHub shortly after starting. */
      checkAppUpdates: z.boolean().default(true),
      /** Also offer preview versions (GitHub pre-releases), for testers. */
      previewUpdates: z.boolean().default(false)
    })
    .default({ closeToTray: false, watchdog: true, autoStart: false, setupDone: false, tourDone: false, checkAppUpdates: true, previewUpdates: false }),
  /** GPU power limits set through basaltctl; a startup task sets them again after Windows starts (main/powerLimit.ts). */
  gpuPower: z
    .looseObject({
      /** Card uuid to its limit, W. */
      limits: z.record(z.string(), z.number().positive()).default({}),
      /** Warn when a card draws clearly more than its limit, or the limit is no longer in place. */
      watch: z.boolean().default(true)
    })
    .default({ limits: {}, watch: true }),
  /** GPU handoff (internally "make room"): step aside while other programs need the GPU. */
  makeRoom: z
    .looseObject({
      enabled: z.boolean().default(false),
      /** list: the programs in `processes`; vram: any program holding at least `vramMib` of VRAM. */
      trigger: z.enum(['list', 'vram']).default('list'),
      /** Executable names the user picked, e.g. "Editor.exe". Empty until the user adds some. */
      processes: z.array(z.string()).default([]),
      vramMib: z.number().int().min(256).default(2048),
      /**
       * auto: adjust the running profile to what is short (more VRAM left free, lighter settings for RAM), and
       * pause when that is not enough; pause: unload the model, the server stays up; stop: stop Basalt;
       * profile: switch to `profileId`.
       */
      action: z.enum(['auto', 'pause', 'stop', 'profile']).default('auto'),
      profileId: z.string().nullable().default(null)
    })
    .default({ enabled: false, trigger: 'list', processes: [], vramMib: 2048, action: 'auto', profileId: null }),
  /** What each profile used at its last full start, measured by basaltctl (profile id to figures). */
  measured: z.record(z.string(), MeasuredSchema).default({}),
  /** API key for profiles with network access; generated on first use. */
  lanKey: z.string().nullable().default(null),
  models: z
    .looseObject({
      /** Folders searched for .basalt packs besides the Basalt folder. */
      extraDirs: z.array(z.string()).default([]),
      /** Single packs added by hand, wherever they are. */
      extraFiles: z.array(z.string()).default([]),
      /** Pack path to its Hugging Face repo, for update checks. */
      repos: z.record(z.string(), z.string()).default({}),
      /** Pack path to the SHA-256 the repo published, for packs basaltctl downloaded. */
      checksums: z.record(z.string(), z.string()).default({}),
      /** Downloads started and not finished yet (running, paused, cut off): they survive a restart. */
      downloads: z.array(PendingDownloadSchema).default([])
    })
    .default({ extraDirs: [], extraFiles: [], repos: {}, checksums: {}, downloads: [] }),
  benchmarks: z.array(BenchResultSchema).default([])
})

/** Parses a settings file; missing fields get their defaults. */
export const parseSettings = (raw: unknown): ReturnType<typeof SettingsSchema.safeParse> => SettingsSchema.safeParse(raw)

export type Settings = z.infer<typeof SettingsSchema>

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({ version: 1 })

export type SettingsPatch = Partial<Omit<Settings, 'version'>>
