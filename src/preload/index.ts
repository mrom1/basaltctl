import { contextBridge, ipcRenderer } from 'electron'
import { Channels, EventChannels, type Api } from '@shared/ipc'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const invoke = ipcRenderer.invoke.bind(ipcRenderer)

const api: Api = {
  appInfo: () => invoke(Channels.appInfo),
  getSettings: () => invoke(Channels.settingsGet),
  updateSettings: (patch) => invoke(Channels.settingsUpdate, patch),
  pickFolder: (title) => invoke(Channels.dialogPickFolder, title),
  pickFile: (title, extensions) => invoke(Channels.dialogPickFile, title, extensions),
  inspectBasalt: (dir) => invoke(Channels.basaltInspect, dir),
  copy: (text) => invoke(Channels.clipboardWrite, text),
  openExternal: (url) => invoke(Channels.openExternal, url),
  openPath: (path) => invoke(Channels.openPath, path),

  saveProfile: (profile) => invoke(Channels.profilesSave, profile),
  deleteProfile: (id) => invoke(Channels.profilesDelete, id),
  addStarterProfiles: (modelPath) => invoke(Channels.profilesStarters, modelPath),
  importConfig: (path) => invoke(Channels.profilesImport, path),
  configPreview: (profile) => invoke(Channels.profilesConfigPreview, profile),

  serverState: () => invoke(Channels.serverState),
  serverStart: (profileId) => invoke(Channels.serverStart, profileId),
  serverStop: () => invoke(Channels.serverStop),
  serverRestart: () => invoke(Channels.serverRestart),
  serverStopExternal: () => invoke(Channels.serverStopExternal),
  serverLog: () => invoke(Channels.serverGetLog),
  serverRuns: () => invoke(Channels.serverRuns),
  setViewBounds: (bounds) => ipcRenderer.send(Channels.viewBounds, bounds),
  reloadView: () => ipcRenderer.send(Channels.viewReload),

  gpuProcesses: () => invoke(Channels.gpuProcesses),

  runChecks: (profileId) => invoke(Channels.checksRun, profileId),
  runFix: (fix) => invoke(Channels.checksFix, fix),

  checkUpdates: () => invoke(Channels.updatesCheck),
  installRelease: (version) => invoke(Channels.updatesInstall, version),
  rollback: () => invoke(Channels.updatesRollback),
  previousInstall: () => invoke(Channels.updatesPrevious),

  energySummary: () => invoke(Channels.energySummary),
  resetEnergy: () => invoke(Channels.energyReset),

  clientsInfo: () => invoke(Channels.clientsInfo),
  testClient: () => invoke(Channels.clientsTest),

  scanModels: () => invoke(Channels.modelsScan),
  verifyModel: (path) => invoke(Channels.modelsVerify, path),
  checkModelRemote: (path) => invoke(Channels.modelsCheckRemote, path),

  runBenchmark: (profileId) => invoke(Channels.benchRun, profileId),
  cancelBenchmark: () => invoke(Channels.benchCancel),

  systemInfo: () => invoke(Channels.appSystem),
  setLoginItem: (enabled) => invoke(Channels.appSetLoginItem, enabled),
  regenerateLanKey: () => invoke(Channels.lanKeyRegenerate),
  gamingState: () => invoke(Channels.gamingState),

  onServerState: (cb) => subscribe(Channels.serverState, cb),
  onServerLog: (cb) => subscribe(Channels.serverLog, cb),
  onGpuSample: (cb) => subscribe(Channels.gpuSample, cb),
  onTask: (cb) => subscribe(Channels.task, cb),
  onSettings: (cb) => subscribe(EventChannels.settingsChanged, cb),
  onGaming: (cb) => subscribe(EventChannels.gamingChanged, cb)
}

contextBridge.exposeInMainWorld('api', api)
