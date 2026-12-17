import type { PriceCatalog } from './apiPricing'
import type { BenchResult, EnergyHour, Profile, Settings, SettingsPatch } from './settings'

export const Channels = {
  appInfo: 'app:info',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  dialogPickFolder: 'dialog:pick-folder',
  dialogPickFile: 'dialog:pick-file',
  basaltInspect: 'basalt:inspect',
  clipboardWrite: 'clipboard:write',
  openExternal: 'shell:open-external',
  openPath: 'shell:open-path',

  profilesSave: 'profiles:save',
  profilesDelete: 'profiles:delete',
  profilesStarters: 'profiles:starters',
  profilesImport: 'profiles:import',
  profilesConfigPreview: 'profiles:config-preview',
  profilesModelDefaults: 'profiles:model-defaults',
  profilesReasoning: 'profiles:reasoning',

  serverState: 'server:state',
  serverLog: 'server:log',
  serverStart: 'server:start',
  serverStop: 'server:stop',
  serverRestart: 'server:restart',
  serverStopExternal: 'server:stop-external',
  serverResume: 'server:resume',
  serverGetLog: 'server:get-log',
  serverRuns: 'server:runs',
  viewBounds: 'view:bounds',
  viewReload: 'view:reload',

  gpuSample: 'gpu:sample',
  gpuProcesses: 'gpu:processes',

  checksRun: 'checks:run',
  checksFix: 'checks:fix',
  task: 'task:progress',

  updatesCheck: 'updates:check',
  updatesInstall: 'updates:install',
  updatesRollback: 'updates:rollback',
  updatesPrevious: 'updates:previous',

  energySummary: 'energy:summary',
  energyHours: 'energy:hours',
  energyReset: 'energy:reset',
  energyPrices: 'energy:prices',
  energyRate: 'energy:rate',
  energyPower: 'energy:power',
  cpuSensor: 'cpu-sensor:status',
  cpuSensorInstall: 'cpu-sensor:install',
  cpuSensorUninstall: 'cpu-sensor:uninstall',
  gpuPower: 'gpu-power:info',
  gpuPowerSet: 'gpu-power:set',
  gpuPowerAlerts: 'gpu-power:alerts',

  clientsInfo: 'clients:info',
  clientsTest: 'clients:test',

  modelsScan: 'models:scan',
  modelsVerify: 'models:verify',
  modelsCheckRemote: 'models:check-remote',

  benchRun: 'bench:run',
  benchCancel: 'bench:cancel',

  appSystem: 'app:system',
  appSetLoginItem: 'app:set-login-item',
  lanKeyRegenerate: 'lan:regenerate-key',
  makeRoomState: 'make-room:state',

  modelsLookup: 'models:lookup',
  modelsDownload: 'models:download',
  modelsDownloadPause: 'models:download-pause',
  modelsAddFile: 'models:add-file',
  modelsRemoveFile: 'models:remove-file',
  modelsDownloads: 'models:downloads',
  modelsDownloadResume: 'models:download-resume',
  modelsDownloadDiscard: 'models:download-discard',
  diskFree: 'disk:free',

  setupFind: 'setup:find',
  setupDefaultDir: 'setup:default-dir',
  setupInstallBasalt: 'setup:install-basalt',
  setupSuggestions: 'setup:suggestions',

  runningPrograms: 'make-room:running-programs',
  appUpdateCheck: 'app-update:check',
  appUpdateDownload: 'app-update:download',
  appUpdateRestart: 'app-update:restart',

  diagStatus: 'diag:status',
  diagInspect: 'diag:inspect',
  diagEnable: 'diag:enable',
  diagDisable: 'diag:disable',
  diagSent: 'diag:sent',
  diagUiLog: 'diag:ui-log',
  reportBuild: 'report:build',
  reportSave: 'report:save',
  reportSend: 'report:send'
} as const

/** A Basalt install found on this PC. */
export interface BasaltCandidate {
  dir: string
  version: string | null
  error: string | null
  /** The one the settings point at. */
  current: boolean
}

/** A model Basalt's README lists, to suggest in setup. */
export interface ModelSuggestion {
  name: string
  repo: string
  context: string
  note: string
}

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

// ---- Server -------------------------------------------------------------------------------

export type ServerStatus = 'stopped' | 'starting' | 'ready' | 'stopping' | 'failed' | 'external'

export interface ServerState {
  status: ServerStatus
  profileId: string | null
  profileName: string | null
  port: number | null
  /** The page and API need this key (network access on). */
  apiKey: string | null
  pid: number | null
  startedAt: number | null
  readyAt: number | null
  /** Load progress while starting, 0-100, when Basalt reports it. */
  loadPercent: number | null
  exitCode: number | null
  /** Plain-language reason for a failed start or a crash. */
  error: string | null
  /** Why the server is stopping or restarting, when it was not the user (make room, watchdog). */
  reason: string | null
  /** The start failed because the profile's port is taken: by what, so the page can offer a way out. */
  conflict: PortConflict | null
  /** The model is unloaded while the server keeps answering: why, e.g. "Editor.exe needs the GPU". */
  paused: string | null
  /** Started with settings adjusted for another program (GPU handoff): what changed. Null: as the profile says. */
  adjusted: string | null
}

export interface PortConflict {
  port: number
  /** The process listening on the port, when Windows tells. */
  pid: number | null
  /** Its program, e.g. "node.exe", and what started it, e.g. "cmd.exe". */
  program: string | null
  parent: string | null
  /** It is a Basalt (answers /health): "Stop it" ends it. */
  basalt: boolean
  /** A free port nearby to use instead, when one was found. */
  freePort: number | null
}

export interface LogLine {
  /** Milliseconds since the epoch. */
  t: number
  text: string
  stream: 'out' | 'err' | 'app'
}

export interface RunRecord {
  id: string
  profileName: string
  startedAt: number
  endedAt: number | null
  exitCode: number | null
  error: string | null
  lines: LogLine[]
}

export interface ViewBounds {
  visible: boolean
  x: number
  y: number
  width: number
  height: number
}

// ---- GPU ----------------------------------------------------------------------------------

/** A running program GPU handoff can watch for. */
export interface RunningProgram {
  /** Executable name, e.g. "Editor.exe". */
  exe: string
  /** Its main window's title, when it has one. */
  title: string
  /** Dedicated VRAM it holds now, MiB. */
  vramMib: number
}

/** A basaltctl release on GitHub. */
export interface AppRelease {
  version: string
  publishedAt: string
  notes: string
  url: string
  assetUrl: string | null
  assetSize: number | null
  /** From GitHub's asset digest; null on releases older than digests. */
  sha256: string | null
}

export interface AppUpdateCheck {
  current: string
  latest: AppRelease | null
  newer: boolean
  /** The portable exe can update itself; other builds link to the release. */
  canUpdate: boolean
  /** The newer release is downloaded and verified, waiting for a restart. */
  downloaded: boolean
  error: string | null
}

export interface GpuSample {
  t: number
  index: number
  name: string
  powerW: number | null
  memUsedMib: number
  memTotalMib: number
  utilPct: number | null
  tempC: number | null
  /** The power limit the driver is asked to hold, W; null where the card cannot report it. */
  limitW: number | null
  /** The card's id (GPU-…), stable where the index is not; '' when not reported. */
  uuid: string
}

export interface GpuProcess {
  pid: number
  name: string
  dedicatedMib: number
}

// ---- Checks -------------------------------------------------------------------------------

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info'

export interface CheckResult {
  id: string
  label: string
  status: CheckStatus
  detail: string
  /** A fix basaltctl can run, e.g. "install-venv". */
  fix: string | null
  fixLabel: string | null
}

export interface TaskProgress {
  task: string
  /** 0-1, or null when unknown. */
  fraction: number | null
  message: string
  done: boolean
  error: string | null
}

// ---- Updates ------------------------------------------------------------------------------

export interface ReleaseInfo {
  version: string
  tag: string
  publishedAt: string
  notes: string
  assetUrl: string | null
  assetSize: number | null
  /** The archive's SHA-256 from GitHub's asset digest, when GitHub has one. */
  sha256: string | null
  url: string
}

export interface UpdateCheck {
  installed: string | null
  latest: ReleaseInfo | null
  /** Releases newer than the installed one, newest first. */
  newer: ReleaseInfo[]
  /** All recent releases, newest first, to install a specific one. */
  releases: ReleaseInfo[]
  error: string | null
}

export interface PreviousInstall {
  version: string
  dir: string
}

/**
 * A model file's own sampling defaults (the GGUF metadata's general.sampling.* keys), by Basalt's request
 * field: temperature, top_p, top_k, min_p, repetition_penalty, penalty_last_n. A field the file lacks is absent.
 */
export interface ModelDefaults {
  sampling: Record<string, number>
  error: string | null
}

/** A model's reasoning levels as the running Basalt reads them from its chat template (/v1/models). */
export interface ReasoningInfo {
  /** Highest first, `none` (thinking off) last. */
  supported: string[]
  /** What a request naming no effort gets; null for a model without levels. */
  default: string | null
}

/** How an update or a rollback went: the version now installed, and whether its Python packages could follow. */
export interface UpdateResult {
  version: string
  /** Set when the release is in place but updating the venv to its packages failed. */
  packagesError: string | null
}

// ---- Energy -------------------------------------------------------------------------------

export interface EnergyPeriod {
  label: string // 'Today' | 'Last 7 days' | 'This month' | 'All time'
  gpuKwh: number
  cpuKwh: number
  kwh: number // gpuKwh + cpuKwh
  /** Electricity cost of kwh, local currency. */
  cost: number
  hours: number // running hours
  busyHours: number // hours with a request running
  /** Hours that had a CPU reading. */
  cpuHours: number
  promptTokens: number
  cachedTokens: number
  outputTokens: number
  requests: number
  /** Every hour in the period with prompt tokens has cacheTracked true. */
  cacheComplete: boolean
}

export interface EnergySummary {
  /** ISO 4217 code, from settings.energy.currencyCode. */
  currency: string
  periods: EnergyPeriod[]
  /** Wh (GPU + CPU) per million output tokens over everything recorded; null under 10,000 tokens. */
  whPerMillion: number | null
  /** GPU draw now, W; null when Basalt is not running. */
  liveWatts: number | null
  /** CPU draw now (package, plus memory where the CPU reports it), W; null when not measured or Basalt is not running. */
  liveCpuWatts: number | null
}

/** One minute of power while Basalt ran: averages over the part of the minute it ran. */
export interface PowerMinute {
  /** Start of the minute, epoch ms. */
  t: number
  gpuW: number
  /** null when the CPU was not measured in that minute. */
  cpuW: number | null
  /** Share of the minute a request was running, 0 to 1. */
  busy: number
}

/** A card's power limit as the driver reports it (main/powerLimit.ts). */
export interface GpuPowerInfo {
  index: number
  uuid: string
  name: string
  /** The limit in effect now, W. */
  limitW: number | null
  /** The card's own limit, which Windows goes back to after a restart. */
  defaultW: number | null
  minW: number | null
  maxW: number | null
  /** The driver lets the limit be changed (laptops and some cards do not). */
  adjustable: boolean
}

export interface PowerLimitResult {
  ok: boolean
  /** The user said no at the Windows prompt. */
  cancelled: boolean
  error: string | null
}

/** A card drawing clearly more than the limit set in basaltctl, or whose limit is no longer in place. */
export interface PowerAlert {
  uuid: string
  index: number
  name: string
  kind: 'over' | 'reset'
  /** The limit set in basaltctl, W. */
  targetW: number
  /** The limit the driver holds now, W. */
  limitW: number | null
  /** For `over`: the average draw that set it off, W. */
  drawW: number | null
  since: number
}

/** The CPU power sensor: a Windows service, installed once with administrator rights (main/cpuSensor.ts). */
export interface CpuSensorInfo {
  /** This build carries the sensor program (a dev run without `npm run sensors` does not). */
  available: boolean
  installed: boolean
  running: boolean
  /** CPU power now (package, plus memory where reported), W; null without a fresh reading. */
  watts: number | null
  vendor: 'amd' | 'intel' | null
  /** Why the service has no reading (PawnIO missing, an unsupported CPU); null when it has one or is not there. */
  error: string | null
  /** The installed service is an older version than this basaltctl ships: installing again updates it. */
  outdated: boolean
}

export interface CpuSensorSetupResult {
  ok: boolean
  /** The user said no at the Windows prompt. */
  cancelled: boolean
  error: string | null
}

// ---- Clients ------------------------------------------------------------------------------

export interface ClientsInfo {
  port: number
  alias: string
  contextLength: number
  apiKey: string | null
  lan: boolean
  lanAddresses: string[]
  running: boolean
}

export interface ClientTestResult {
  ok: boolean
  reply: string
  ttftMs: number | null
  totalMs: number
  outputTokens: number | null
  tokensPerSecond: number | null
  error: string | null
}

// ---- Models -------------------------------------------------------------------------------

export interface PackInfo {
  path: string
  name: string
  sizeBytes: number
  modifiedAt: number
  /** SHA-256 from the Hugging Face download metadata next to it, when there is one. */
  expectedSha256: string | null
  repo: string | null
  usedBy: string[]
}

export interface VerifyResult {
  path: string
  sha256: string
  matches: boolean | null
}

export interface RemoteCheck {
  path: string
  repo: string
  /** The remote file's SHA-256 on the main branch, or null when the file is not there. */
  remoteSha256: string | null
  updateAvailable: boolean | null
  error: string | null
}

// ---- System -------------------------------------------------------------------------------

export interface SystemInfo {
  loginItem: boolean
  canSetLoginItem: boolean
}

export interface MakeRoomState {
  /** The program that needs the GPU now, if any. */
  detected: string | null
  /** GPU handoff is handling it (watching, or changed Basalt and undoes that when it closes). */
  active: boolean
  /**
   * What was done: watching (there was room, nothing changed), adjusted (started again with what was short
   * given back), paused (model unloaded), stopped, switched (to the other profile).
   */
  done: 'watching' | 'adjusted' | 'paused' | 'stopped' | 'switched' | null
  /** In words, for the page: what changed or why. */
  note: string | null
}

// ---- Hugging Face downloads ---------------------------------------------------------------

export interface HfPack {
  /** Path in the repository. */
  path: string
  bytes: number
  sha256: string
}

export interface HfRepo {
  repo: string
  /** The commit the download is pinned to, so every range comes from the same file. */
  revision: string
  gated: boolean
  packs: HfPack[]
  /** Basalt configs the repository ships (basalt_*.json). */
  configs: string[]
  /** The pack the link pointed at, if it named one. */
  preselect: string | null
}

export interface HfLookup {
  repo: HfRepo
  /** Where packs of this repository go by default: <basalt>\models\<name>. */
  defaultDir: string
  /** Bytes already downloaded per pack path, from an earlier paused download into defaultDir. */
  partial: Record<string, number>
}

export interface DownloadRequest {
  repo: string
  revision: string
  gated: boolean
  pack: HfPack
  destDir: string
  addStarterProfiles: boolean
}

/** A download that was started and has not finished: running now, paused, or cut off (a crash, a restart). */
export interface DownloadStatus {
  /** destDir + pack path; identifies the download for resume and discard. */
  key: string
  request: DownloadRequest
  running: boolean
  /** Bytes on disk already (for one that is not running; a running one reports through the "download" task). */
  doneBytes: number
  /** Why it stopped last time, when it did not stop by pausing. */
  error: string | null
}

// ---- Diagnostics and problem reports ------------------------------------------------------

/** What a diagnostics code does, shown before it is turned on. */
export interface DiagCodeInfo {
  /** Whose logs these are, e.g. a tester's name. */
  name: string
  dataset: string
  /** Where the logs go, e.g. eu-central-1.aws.edge.axiom.co. */
  host: string
  apps: string[]
  /** Last day it works, YYYY-MM-DD. */
  exp: string
  iat: string
}

export interface DiagSendStats {
  queued: number
  sent: number
  dropped: number
  lastSentAt: number | null
  lastError: string | null
  nextTryAt: number | null
}

export interface DiagStatus {
  on: boolean
  code: DiagCodeInfo | null
  stats: DiagSendStats | null
  /** Why diagnostics turned themselves off (code ended or revoked); null when the user did it or they never ran. */
  offReason: string | null
  /** The local log folder (every build keeps one). */
  logDir: string
  /** The local copy of everything sent. */
  sentFile: string
}

export interface ProblemReportInput {
  what: string
  expected: string
  contact: string
}

export interface ProblemReport {
  /** Short id to quote, e.g. R-7K2F9Q. */
  id: string
  createdAt: number
  fileName: string
  /** The whole report, as it would be saved or sent (already filtered). */
  text: string
}

/** The whole surface the renderer can reach, exposed as window.api by the preload. */
export interface Api {
  appInfo(): Promise<AppInfo>
  getSettings(): Promise<Settings>
  updateSettings(patch: SettingsPatch): Promise<Settings>
  pickFolder(title: string): Promise<string | null>
  pickFile(title: string, extensions: string[]): Promise<string | null>
  inspectBasalt(dir: string): Promise<BasaltInstall>
  copy(text: string): Promise<void>
  openExternal(url: string): Promise<void>
  openPath(path: string): Promise<void>

  saveProfile(profile: Profile): Promise<Settings>
  deleteProfile(id: string): Promise<Settings>
  addStarterProfiles(modelPath: string): Promise<Settings>
  importConfig(path: string): Promise<{ settings: Settings; imported: number; error: string | null }>
  configPreview(profile: Profile): Promise<string>
  /** The sampling defaults stored in a .basalt file, read without loading the model. */
  modelDefaults(modelPath: string): Promise<ModelDefaults>
  /** The running Basalt's reasoning levels for a profile's model; null when that profile is not running. */
  profileReasoning(profileId: string): Promise<ReasoningInfo | null>

  serverState(): Promise<ServerState>
  serverStart(profileId: string): Promise<ServerState>
  serverStop(): Promise<ServerState>
  serverRestart(): Promise<ServerState>
  /** Stops a Basalt this app did not start (status "external"). */
  serverStopExternal(): Promise<ServerState>
  /** Loads a paused model now; 'busy' when the GPU is still too full. */
  serverResume(): Promise<'loaded' | 'busy' | 'failed'>
  serverLog(): Promise<LogLine[]>
  serverRuns(): Promise<RunRecord[]>
  setViewBounds(bounds: ViewBounds): void
  reloadView(): void

  gpuProcesses(): Promise<GpuProcess[]>

  runChecks(profileId: string | null): Promise<CheckResult[]>
  runFix(fix: string): Promise<void>

  checkUpdates(): Promise<UpdateCheck>
  installRelease(version: string): Promise<UpdateResult>
  rollback(): Promise<UpdateResult>
  previousInstall(): Promise<PreviousInstall | null>

  energySummary(): Promise<EnergySummary>
  /** Hourly records from a key on ("YYYY-MM", "YYYY-MM-DD" or "YYYY-MM-DDTHH"), for the chart. */
  energyHours(since: string): Promise<EnergyHour[]>
  resetEnergy(): Promise<Settings>
  energyPrices(refresh: boolean): Promise<PriceCatalog>
  energyRate(code: string): Promise<{ rate: number | null; date: string | null; error: string | null }>
  /** Power by the minute from `since` (epoch ms) on; up to the last 48 hours are kept. */
  energyPower(since: number): Promise<PowerMinute[]>
  cpuSensor(): Promise<CpuSensorInfo>
  /** Installs (or updates) the CPU sensor service; Windows asks the user for administrator rights. */
  installCpuSensor(): Promise<CpuSensorSetupResult>
  uninstallCpuSensor(): Promise<CpuSensorSetupResult>
  /** Each card's power limit and allowed range, from the driver. */
  gpuPower(): Promise<GpuPowerInfo[]>
  /**
   * Sets power limits (card uuid to W; null goes back to the card's default) with administrator rights, and keeps
   * them across restarts with a startup task.
   */
  setPowerLimits(changes: Record<string, number | null>): Promise<PowerLimitResult>
  powerAlerts(): Promise<PowerAlert[]>

  clientsInfo(): Promise<ClientsInfo | null>
  testClient(): Promise<ClientTestResult>

  scanModels(): Promise<PackInfo[]>
  verifyModel(path: string): Promise<VerifyResult>
  checkModelRemote(path: string): Promise<RemoteCheck>

  runBenchmark(profileId: string): Promise<BenchResult>
  cancelBenchmark(): Promise<void>

  systemInfo(): Promise<SystemInfo>
  setLoginItem(enabled: boolean): Promise<SystemInfo>
  regenerateLanKey(): Promise<Settings>
  makeRoomState(): Promise<MakeRoomState>

  /** Reads a Hugging Face link and lists the repository's .basalt packs. */
  lookupModel(link: string): Promise<HfLookup>
  /** Downloads (or resumes) a pack; resolves with its local path. Progress arrives as task "download". */
  downloadModel(request: DownloadRequest): Promise<string>
  pauseDownload(): Promise<void>
  /** Unfinished downloads, running or paused; they are kept in the settings until finished or discarded. */
  downloads(): Promise<DownloadStatus[]>
  /** Continues a paused or cut-off download where it stopped. */
  resumeDownload(key: string): Promise<string>
  /** Stops a download if it runs and deletes what it downloaded so far. */
  discardDownload(key: string): Promise<void>
  /** Picks a .basalt file anywhere and adds it to the list. */
  addModelFile(): Promise<Settings>
  /** Takes a hand-added file off the list (the file stays on disk). */
  removeModelFile(path: string): Promise<Settings>
  /** Free bytes on the drive a folder is (or would be) on; null when unknown. */
  diskFree(path: string): Promise<number | null>

  /** Basalt installs found on this PC (beside the app, usual folders on each drive, Downloads, a running one). */
  findBasalt(): Promise<BasaltCandidate[]>
  /** Where setup installs Basalt by default: beside the app's own folder. */
  defaultBasaltDir(): Promise<string>
  /** Downloads the latest Basalt release into dir (new or empty) and makes it the Basalt folder. Task "setup". */
  installBasalt(dir: string): Promise<Settings>
  /** Models to suggest, from the installed Basalt's README. */
  modelSuggestions(): Promise<ModelSuggestion[]>

  /** Programs running now (with a window or VRAM), most VRAM first, to pick for GPU handoff. */
  runningPrograms(): Promise<RunningProgram[]>

  /** Looks for a newer basaltctl on GitHub. */
  checkAppUpdate(): Promise<AppUpdateCheck>
  /** Downloads and verifies it next to the running exe. Task "app-update". */
  downloadAppUpdate(): Promise<AppUpdateCheck>
  /** Quits (stopping Basalt), swaps in the downloaded exe and starts it, resuming a running profile. */
  restartToUpdate(): Promise<void>

  diagStatus(): Promise<DiagStatus>
  /** What a pasted code would do; rejects with the reason when the code is not accepted. */
  inspectDiagCode(code: string): Promise<DiagCodeInfo>
  enableDiag(code: string): Promise<DiagStatus>
  /** Turns diagnostics off; what was not sent yet is deleted. */
  disableDiag(): Promise<DiagStatus>
  /** The last events that were sent, one JSON object per line. */
  diagSentText(): Promise<string>
  /** An event from the window (page changes, errors) for the log. */
  logUi(level: 'info' | 'warn' | 'error', event: string, msg: string, data?: unknown): void
  /** Collects a problem report (nothing leaves the PC). */
  buildReport(input: ProblemReportInput): Promise<ProblemReport>
  /** Saves it where the user picks; null when cancelled. */
  saveReport(report: ProblemReport): Promise<string | null>
  /** With diagnostics on: sends it with the logs. */
  sendReport(report: ProblemReport): Promise<void>

  onServerState(cb: (state: ServerState) => void): () => void
  onServerLog(cb: (lines: LogLine[]) => void): () => void
  onGpuSample(cb: (samples: GpuSample[]) => void): () => void
  onTask(cb: (p: TaskProgress) => void): () => void
  onSettings(cb: (s: Settings) => void): () => void
  onMakeRoom(cb: (m: MakeRoomState) => void): () => void
  /** The update check basaltctl makes by itself shortly after it starts. */
  onAppUpdate(cb: (u: AppUpdateCheck) => void): () => void
  /** The check for new Basalt releases basaltctl makes by itself (after the start, then every 6 hours). */
  onBasaltUpdate(cb: (u: UpdateCheck) => void): () => void
  onDiag(cb: (s: DiagStatus) => void): () => void
  /** The power watchdog's warnings, whenever they change. */
  onPowerAlerts(cb: (alerts: PowerAlert[]) => void): () => void
}

export const EventChannels = {
  settingsChanged: 'settings:changed',
  makeRoomChanged: 'make-room:changed',
  appUpdate: 'app-update:available',
  basaltUpdate: 'basalt-update:checked',
  diagChanged: 'diag:changed',
  powerAlerts: 'gpu-power:alerts-changed'
} as const
