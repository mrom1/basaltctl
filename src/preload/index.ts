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
  modelDefaults: (modelPath) => invoke(Channels.profilesModelDefaults, modelPath),
  profileReasoning: (profileId) => invoke(Channels.profilesReasoning, profileId),

  serverState: () => invoke(Channels.serverState),
  serverStart: (profileId) => invoke(Channels.serverStart, profileId),
  serverStop: () => invoke(Channels.serverStop),
  serverRestart: () => invoke(Channels.serverRestart),
  serverStopExternal: () => invoke(Channels.serverStopExternal),
  serverResume: () => invoke(Channels.serverResume),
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
  energyHours: (since) => invoke(Channels.energyHours, since),
  resetEnergy: () => invoke(Channels.energyReset),
  energyPrices: (refresh) => invoke(Channels.energyPrices, refresh),
  energyRate: (code) => invoke(Channels.energyRate, code),
  energyPower: (since) => invoke(Channels.energyPower, since),
  cpuSensor: () => invoke(Channels.cpuSensor),
  installCpuSensor: () => invoke(Channels.cpuSensorInstall),
  uninstallCpuSensor: () => invoke(Channels.cpuSensorUninstall),
  gpuPower: () => invoke(Channels.gpuPower),
  setPowerLimits: (changes) => invoke(Channels.gpuPowerSet, changes),
  powerAlerts: () => invoke(Channels.gpuPowerAlerts),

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
  makeRoomState: () => invoke(Channels.makeRoomState),

  lookupModel: (link) => invoke(Channels.modelsLookup, link),
  downloadModel: (request) => invoke(Channels.modelsDownload, request),
  pauseDownload: () => invoke(Channels.modelsDownloadPause),
  downloads: () => invoke(Channels.modelsDownloads),
  resumeDownload: (key) => invoke(Channels.modelsDownloadResume, key),
  discardDownload: (key) => invoke(Channels.modelsDownloadDiscard, key),
  addModelFile: () => invoke(Channels.modelsAddFile),
  removeModelFile: (path) => invoke(Channels.modelsRemoveFile, path),
  diskFree: (path) => invoke(Channels.diskFree, path),

  findBasalt: () => invoke(Channels.setupFind),
  defaultBasaltDir: () => invoke(Channels.setupDefaultDir),
  installBasalt: (dir) => invoke(Channels.setupInstallBasalt, dir),
  modelSuggestions: () => invoke(Channels.setupSuggestions),

  runningPrograms: () => invoke(Channels.runningPrograms),
  checkAppUpdate: () => invoke(Channels.appUpdateCheck),
  downloadAppUpdate: () => invoke(Channels.appUpdateDownload),
  restartToUpdate: () => invoke(Channels.appUpdateRestart),

  diagStatus: () => invoke(Channels.diagStatus),
  inspectDiagCode: (code) => invoke(Channels.diagInspect, code),
  enableDiag: (code) => invoke(Channels.diagEnable, code),
  disableDiag: () => invoke(Channels.diagDisable),
  diagSentText: () => invoke(Channels.diagSent),
  logUi: (level, event, msg, data) => ipcRenderer.send(Channels.diagUiLog, level, event, msg, data),
  buildReport: (input) => invoke(Channels.reportBuild, input),
  saveReport: (report) => invoke(Channels.reportSave, report),
  sendReport: (report) => invoke(Channels.reportSend, report),

  onServerState: (cb) => subscribe(Channels.serverState, cb),
  onServerLog: (cb) => subscribe(Channels.serverLog, cb),
  onGpuSample: (cb) => subscribe(Channels.gpuSample, cb),
  onTask: (cb) => subscribe(Channels.task, cb),
  onSettings: (cb) => subscribe(EventChannels.settingsChanged, cb),
  onMakeRoom: (cb) => subscribe(EventChannels.makeRoomChanged, cb),
  onAppUpdate: (cb) => subscribe(EventChannels.appUpdate, cb),
  onBasaltUpdate: (cb) => subscribe(EventChannels.basaltUpdate, cb),
  onDiag: (cb) => subscribe(EventChannels.diagChanged, cb),
  onPowerAlerts: (cb) => subscribe(EventChannels.powerAlerts, cb)
}

// Errors in the window go to the app's log (and, with diagnostics on, to the developer).
const describe = (e: unknown): { msg: string; stack?: string } =>
  e instanceof Error ? { msg: `${e.name}: ${e.message}`, stack: e.stack?.split('\n').slice(0, 8).join('\n') } : { msg: String(e) }
// The preload is typed without the DOM library.
const win = globalThis as unknown as { addEventListener<E>(type: string, cb: (ev: E) => void): void }
win.addEventListener<{ error?: unknown; message?: string; filename?: string; lineno?: number }>('error', (ev) => {
  const d = describe(ev.error ?? ev.message)
  api.logUi('error', 'ui.error', d.msg, { stack: d.stack, source: `${ev.filename}:${ev.lineno}` })
})
win.addEventListener<{ reason?: unknown }>('unhandledrejection', (ev) => {
  const d = describe(ev.reason)
  api.logUi('error', 'ui.rejection', d.msg, { stack: d.stack })
})

contextBridge.exposeInMainWorld('api', api)
