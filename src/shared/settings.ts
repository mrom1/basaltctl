import { z } from 'zod'

// Loose objects keep keys this version does not know, so a settings file written by a newer
// BasaltDeck survives being opened and saved by an older one.
export const SettingsSchema = z.looseObject({
  version: z.literal(1),
  /** Folder of the extracted Basalt release (holds bin\basalt.exe), or null until chosen. */
  basaltDir: z.string().nullable()
})

export type Settings = z.infer<typeof SettingsSchema>

export const DEFAULT_SETTINGS: Settings = { version: 1, basaltDir: null }

export type SettingsPatch = Partial<Omit<Settings, 'version'>>
