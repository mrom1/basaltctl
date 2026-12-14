import { contextBridge, ipcRenderer } from 'electron'
import { Channels, type Api } from '@shared/ipc'

const api: Api = {
  appInfo: () => ipcRenderer.invoke(Channels.appInfo),
  getSettings: () => ipcRenderer.invoke(Channels.settingsGet),
  updateSettings: (patch) => ipcRenderer.invoke(Channels.settingsUpdate, patch),
  pickFolder: (title) => ipcRenderer.invoke(Channels.dialogPickFolder, title),
  inspectBasalt: (dir) => ipcRenderer.invoke(Channels.basaltInspect, dir)
}

contextBridge.exposeInMainWorld('api', api)
