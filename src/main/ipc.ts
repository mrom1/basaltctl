import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { Channels, type AppInfo } from '@shared/ipc'
import type { SettingsPatch } from '@shared/settings'
import { inspectBasalt } from './basalt'
import type { SettingsStore } from './settingsStore'

export function registerIpc(store: SettingsStore, portable: boolean, warnings: string[]): void {
  ipcMain.handle(Channels.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    settingsPath: store.path,
    portable,
    warnings
  }))

  ipcMain.handle(Channels.settingsGet, () => store.get())
  ipcMain.handle(Channels.settingsUpdate, (_event, patch: SettingsPatch) => store.update(patch))

  ipcMain.handle(Channels.dialogPickFolder, async (event, title: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title, properties: ['openDirectory' as const] }
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(Channels.basaltInspect, (_event, dir: string) => inspectBasalt(dir))
}
