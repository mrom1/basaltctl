import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DEFAULT_SETTINGS, parseSettings, SettingsSchema, type Settings, type SettingsPatch } from '@shared/settings'

/**
 * Merges a patch over the settings: plain objects merge key by key (so a patch carrying one nested
 * section keeps the others), everything else — arrays, scalars — replaces.
 */
function mergePatch(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key]
    out[key] =
      value !== null && typeof value === 'object' && !Array.isArray(value) && current !== null && typeof current === 'object' && !Array.isArray(current)
        ? mergePatch(current as Record<string, unknown>, value as Record<string, unknown>)
        : value
  }
  return out
}

/**
 * The single settings file. A missing file means defaults (nothing is written until the
 * first change). A file that cannot be read as valid settings is moved aside, never
 * overwritten, so a hand edit gone wrong is recoverable.
 */
export class SettingsStore {
  private settings: Settings = structuredClone(DEFAULT_SETTINGS)
  /** Writes run one after another, so a slow write never lands after a newer one. */
  private queue: Promise<void> = Promise.resolve()

  constructor(
    readonly path: string,
    private readonly onChange: (settings: Settings) => void = () => {}
  ) {}

  /** Loads the file and returns the problems met, for the UI to show. */
  async load(now: Date = new Date()): Promise<string[]> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      return [`Could not read ${this.path}: ${(error as Error).message}. Using defaults.`]
    }

    // Notepad and PowerShell 5.1 save UTF-8 with a byte-order mark; JSON.parse rejects it.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)

    let problem: string
    try {
      const parsed = parseSettings(JSON.parse(text))
      if (parsed.success) {
        this.settings = parsed.data
        return []
      }
      problem = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    } catch (error) {
      problem = (error as Error).message
    }

    const aside = `${this.path}.broken-${now.toISOString().replace(/[:.]/g, '-')}`
    await rename(this.path, aside)
    return [`The settings file was not valid (${problem}). It was moved to ${aside} and defaults are in use.`]
  }

  get(): Settings {
    return structuredClone(this.settings)
  }

  async update(patch: SettingsPatch): Promise<Settings> {
    return this.mutate((s) => mergePatch(s as unknown as Record<string, unknown>, patch as Record<string, unknown>) as unknown as Settings)
  }

  /** Applies a change to a copy, validates it, then writes it. */
  async mutate(change: (settings: Settings) => Settings): Promise<Settings> {
    const next = SettingsSchema.parse({ ...change(this.get()), version: 1 })
    this.settings = next
    const write = this.queue.then(() => this.write(next))
    this.queue = write.catch(() => {})
    await write
    this.onChange(this.get())
    return this.get()
  }

  /** Write-then-rename, so a crash mid-write leaves the old file intact. No BOM. */
  private async write(settings: Settings): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
    await rename(tmp, this.path)
  }
}
