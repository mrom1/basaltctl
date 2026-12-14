import type { Settings, SettingsPatch } from './settings'

export const Channels = {
  appInfo: 'app:info',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  dialogPickFolder: 'dialog:pick-folder',
  basaltInspect: 'basalt:inspect'
} as const

export interface AppInfo {
  version: string
  settingsPath: string
  /** True when running as the packaged portable exe. */
  portable: boolean
  /** Problems met while loading the settings file, for the UI to show once. */
  warnings: string[]
}

export interface BasaltInstall {
  dir: string
  /** bin\basalt.exe exists in dir. */
  found: boolean
  /** `basalt.exe --version` output, e.g. "v0.7.3"; null when it could not be run. */
  version: string | null
  /** Why version is null: missing exe, or the exe failed (often missing CUDA DLLs). */
  error: string | null
}

/** The whole surface the renderer can reach, exposed as window.api by the preload. */
export interface Api {
  appInfo(): Promise<AppInfo>
  getSettings(): Promise<Settings>
  updateSettings(patch: SettingsPatch): Promise<Settings>
  pickFolder(title: string): Promise<string | null>
  inspectBasalt(dir: string): Promise<BasaltInstall>
}
