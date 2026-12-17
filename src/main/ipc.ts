import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, rm, statfs, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, shell, type IpcMainInvokeEvent } from 'electron'
import {
  Channels, type AppInfo, type AppRelease, type DownloadRequest, type DownloadStatus, type HfLookup, type ProblemReport, type ProblemReportInput,
  type PowerLimitResult, type SystemInfo, type TaskProgress, type ViewBounds
} from '@shared/ipc'
import { ProfileSchema, type Profile, type Settings, type SettingsPatch } from '@shared/settings'
import { inspectBasalt } from './basalt'
import { runBench } from './bench'
import { runChecks } from './checks'
import { clientsInfo, testClient } from './clients'
import type { Diagnostics } from './diag/diagnostics'
import type { Logger } from './diag/logger'
import type { RedactContext } from './diag/redact'
import { buildReport } from './diag/report'
import { runSensorSetup, SENSOR_VERSION, serviceStatus, type CpuSensorClient } from './cpuSensor'
import { readPowerLimits, runLimitScript, systemSmi, type PowerWatch } from './powerLimit'
import type { EnergyMeter } from './energy'
import { installFfmpeg, installVenv, type Report } from './fixes'
import { gpuProcesses, runningPrograms, type GpuSampler } from './gpu'
import { checkAppUpdate, downloadAppUpdate, relaunchArgs, scheduleSwap } from './selfUpdate'
import { describeRepo, fileUrl, hfToken, parseHfLink } from './hf'
import { defaultInstallDir, findInstalls, installBasalt, installCudaRuntime, installVcRuntime, modelSuggestions } from './install'
import type { MakeRoomWatcher } from './makeRoom'
import { fetchReasoning, readModelDefaults } from './modelDefaults'
import { checkRemote, downloadPack, scanPacks, verifyPack } from './models'
import { createPriceCatalog, fetchUsdRate } from './apiPrices'
import { apiKeyFileFor, buildBasaltConfig, configPathFor, importBasaltConfig, serializeConfig, starterProfiles } from './profiles'
import type { ServerManager } from './server'
import type { SettingsStore } from './settingsStore'
import { checkUpdates, installRelease, previousInstall, rollback } from './updates'
import { broadcast } from './util/broadcast'
import { discardPartial, DownloadCancelled, partialBytes } from './util/parallelDownload'
import type { BasaltPageView } from './view'

export interface Services {
  store: SettingsStore
  server: ServerManager
  gpu: GpuSampler
  meter: EnergyMeter
  cpuSensor: CpuSensorClient
  /** The folder with basaltctl-sensors.exe, PawnIO's installer and its modules. */
  sensorsDir: string
  makeRoom: MakeRoomWatcher
  power: PowerWatch
  view: () => BasaltPageView | null
  portable: boolean
  warnings: string[]
  log: Logger
  diag: Diagnostics
  /** Versions, Windows, CPU, GPU, Basalt: for reports and the start of a diagnostics session. */
  systemInfo(): Promise<Record<string, unknown>>
  redact(): RedactContext
}

const newKey = (): string => `bctl-${randomBytes(24).toString('base64url')}`

/** Runs a long job, reporting progress to the renderer as `task:progress` events. */
async function runTask<T>(task: string, fn: (report: Report) => Promise<T>): Promise<T> {
  const send = (p: TaskProgress): void => broadcast(Channels.task, p)
  try {
    const result = await fn((message, fraction = null) => send({ task, message, fraction: fraction ?? null, done: false, error: null }))
    send({ task, message: 'Done', fraction: 1, done: true, error: null })
    return result
  } catch (error) {
    const message = (error as Error).message
    send({ task, message, fraction: null, done: true, error: message })
    throw error
  }
}

function requireBasaltDir(s: Settings): string {
  if (!s.basaltDir) throw new Error('Choose the Basalt folder in Settings first.')
  return s.basaltDir
}

function loginItemPath(): string {
  // The portable launcher's own path, not the temp folder it unpacks to.
  return process.env['PORTABLE_EXECUTABLE_FILE'] ?? process.execPath
}

function systemInfo(): SystemInfo {
  const can = app.isPackaged
  return { loginItem: can && app.getLoginItemSettings({ path: loginItemPath(), args: ['--hidden'] }).openAtLogin, canSetLoginItem: can }
}

export interface IpcHandle {
  /** Pauses a running model download and waits until its progress record is written (on quit). */
  pauseDownload(): Promise<void>
}

// Calls that change something are logged with how long they took; reads only when they fail.
const ACTIONS = new Set<string>([
  Channels.serverStart, Channels.serverStop, Channels.serverRestart, Channels.serverStopExternal, Channels.serverResume,
  Channels.profilesSave, Channels.profilesDelete, Channels.profilesStarters, Channels.profilesImport,
  Channels.checksFix, Channels.updatesInstall, Channels.updatesRollback, Channels.energyReset,
  Channels.modelsVerify, Channels.modelsAddFile, Channels.modelsRemoveFile, Channels.modelsDownloadPause, Channels.modelsDownloadDiscard,
  Channels.setupInstallBasalt, Channels.appUpdateDownload, Channels.appUpdateRestart, Channels.benchRun, Channels.benchCancel,
  Channels.appSetLoginItem, Channels.lanKeyRegenerate, Channels.clientsTest, Channels.settingsUpdate
])
// The first argument says what the call was about and is safe to log (a fix's name, a version, a profile id).
const SAFE_ARG = new Set<string>([Channels.checksFix, Channels.updatesInstall, Channels.serverStart, Channels.benchRun, Channels.profilesDelete, Channels.appSetLoginItem])

export function registerIpc(svc: Services): IpcHandle {
  const { store, server, meter, cpuSensor, sensorsDir, log } = svc
  let benchAbort: AbortController | null = null
  const prices = createPriceCatalog({ file: join(app.getPath('userData'), 'api-prices.json'), fetch: (url) => net.fetch(url, { cache: 'no-store' } as RequestInit) })

  type Handler = (event: IpcMainInvokeEvent, ...args: any[]) => unknown
  const handle = (channel: string, fn: Handler): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      const t0 = Date.now()
      const what = (): Record<string, unknown> => ({
        ms: Date.now() - t0,
        ...(SAFE_ARG.has(channel) ? { arg: args[0] } : {}),
        // Which settings changed, not their values.
        ...(channel === Channels.settingsUpdate && args[0] && typeof args[0] === 'object' ? { keys: Object.keys(args[0] as object) } : {})
      })
      try {
        const result = await fn(event, ...args)
        if (ACTIONS.has(channel)) log.info('action', channel, what())
        return result
      } catch (error) {
        log.warn('action.failed', `${channel}: ${(error as Error).message}`, what())
        throw error
      }
    })
  }

  /** Stops the server around a job that needs the GPU or the Basalt files, then restarts it. */
  const withServerStopped = async <T>(why: string, job: () => Promise<T>): Promise<T> => {
    const s = server.getState()
    if (s.status === 'external') throw new Error('A Basalt started outside basaltctl is running. Stop it first.')
    const resume = server.isRunning() ? s.profileId : null
    if (resume) await server.stop(why)
    try {
      return await job()
    } finally {
      if (resume) void server.start(resume, `back after: ${why}`)
    }
  }

  handle(Channels.appInfo, (): AppInfo => ({ version: app.getVersion(), settingsPath: store.path, portable: svc.portable, warnings: svc.warnings }))
  handle(Channels.settingsGet, () => store.get())
  handle(Channels.settingsUpdate, (_e, patch: SettingsPatch) => store.update(patch))

  handle(Channels.dialogPickFolder, async (event, title: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title, properties: ['openDirectory' as const] }
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  handle(Channels.dialogPickFile, async (event, title: string, extensions: string[]) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title, properties: ['openFile' as const], filters: [{ name: extensions.join(', '), extensions }] }
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  handle(Channels.basaltInspect, (_e, dir: string) => inspectBasalt(dir))
  handle(Channels.clipboardWrite, (_e, text: string) => clipboard.writeText(text))
  handle(Channels.openExternal, (_e, url: string) => (/^https?:\/\//.test(url) ? shell.openExternal(url) : undefined))
  handle(Channels.openPath, async (_e, path: string) => {
    // shell.openPath resolves with a message on failure; surface it instead of failing silently.
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  })

  // ---- Profiles
  handle(Channels.profilesSave, (_e, input: Profile) => {
    const profile = ProfileSchema.parse(input)
    return store.mutate((s) => {
      const exists = s.profiles.some((p) => p.id === profile.id)
      return {
        ...s,
        profiles: exists ? s.profiles.map((p) => (p.id === profile.id ? profile : p)) : [...s.profiles, profile],
        activeProfileId: s.activeProfileId ?? profile.id,
        lanKey: profile.lan && !s.lanKey ? newKey() : s.lanKey
      }
    })
  })
  handle(Channels.profilesDelete, async (_e, id: string) => {
    // Its generated config and key file go too; Basalt's totals file next to them is kept.
    const dir = store.get().basaltDir
    if (dir) await Promise.all([configPathFor(dir, id), apiKeyFileFor(dir, id)].map((f) => rm(f, { force: true })))
    return store.mutate((s) => {
      const profiles = s.profiles.filter((p) => p.id !== id)
      return {
        ...s,
        profiles,
        activeProfileId: s.activeProfileId === id ? (profiles[0]?.id ?? null) : s.activeProfileId,
        makeRoom: { ...s.makeRoom, profileId: s.makeRoom.profileId === id ? null : s.makeRoom.profileId }
      }
    })
  })
  handle(Channels.profilesStarters, (_e, modelPath: string) =>
    store.mutate((s) => {
      const added = starterProfiles(modelPath, randomUUID)
      return { ...s, profiles: [...s.profiles, ...added], activeProfileId: s.activeProfileId ?? added[0]?.id ?? null }
    })
  )
  handle(Channels.profilesImport, async (_e, path: string) => {
    try {
      let text = await readFile(path, 'utf8')
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
      const added = importBasaltConfig(JSON.parse(text), dirname(path), randomUUID, basename(path, extname(path)))
      const settings = await store.mutate((s) => ({ ...s, profiles: [...s.profiles, ...added], activeProfileId: s.activeProfileId ?? added[0]?.id ?? null }))
      return { settings, imported: added.length, error: null }
    } catch (error) {
      return { settings: store.get(), imported: 0, error: `Could not import ${basename(path)}: ${(error as Error).message}` }
    }
  })
  handle(Channels.profilesConfigPreview, (_e, input: Profile) => {
    const parsed = ProfileSchema.safeParse(input)
    return parsed.success ? serializeConfig(buildBasaltConfig(parsed.data)) : `Not valid yet:\n${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n')}`
  })
  handle(Channels.profilesModelDefaults, async (_e, modelPath: string) => {
    const dir = store.get().basaltDir
    return dir ? readModelDefaults(dir, modelPath) : { sampling: {}, error: 'Choose the Basalt folder in Settings first.' }
  })
  handle(Channels.profilesReasoning, async (_e, profileId: string) => {
    // This window's server running the profile, or a Basalt started elsewhere on the profile's port.
    const s = server.getState()
    const profile = store.get().profiles.find((p) => p.id === profileId)
    const runs = (s.status === 'ready' && s.profileId === profileId) || (s.status === 'external' && s.port === profile?.port)
    return runs && s.port !== null ? fetchReasoning(s.port, s.apiKey) : null
  })

  // ---- Server
  handle(Channels.serverState, () => server.getState())
  handle(Channels.serverStart, async (_e, profileId: string) => {
    await store.update({ activeProfileId: profileId })
    return server.start(profileId)
  })
  handle(Channels.serverStop, () => server.stop())
  handle(Channels.serverRestart, () => server.restart())
  handle(Channels.serverStopExternal, () => server.stopExternal())
  handle(Channels.serverResume, () => server.resume('loaded by hand'))
  handle(Channels.serverGetLog, () => server.getLog())
  handle(Channels.serverRuns, () => server.getRuns())
  ipcMain.on(Channels.viewBounds, (_e, bounds: ViewBounds) => svc.view()?.setBounds(bounds))
  ipcMain.on(Channels.viewReload, () => svc.view()?.reload())

  // ---- GPU
  handle(Channels.gpuProcesses, () => gpuProcesses(svc.gpu.latest[0]?.memTotalMib ?? null))

  // ---- Checks and fixes
  handle(Channels.checksRun, (_e, profileId: string | null) => {
    const s = store.get()
    const state = server.getState()
    return runChecks({
      settings: s,
      profile: s.profiles.find((p) => p.id === profileId) ?? null,
      gpu: svc.gpu.latest,
      ownPort: server.isRunning() ? state.port : null,
      externalPort: state.status === 'external' ? state.port : null
    })
  })
  handle(Channels.checksFix, async (_e, fix: string) => {
    if (fix === 'open-driver-page') return shell.openExternal('https://www.nvidia.com/en-us/drivers/')
    if (fix === 'install-vcredist') return runTask('fix', (r) => installVcRuntime(r))
    const dir = requireBasaltDir(store.get())
    if (fix === 'install-venv') return runTask('fix', (r) => installVenv(dir, r))
    if (fix === 'install-ffmpeg') return runTask('fix', (r) => installFfmpeg(dir, r))
    if (fix === 'install-cuda') return runTask('fix', (r) => installCudaRuntime(dir, r))
    throw new Error(`Unknown fix ${fix}`)
  })

  // ---- Setup
  // The folder the app itself lives in (the portable exe's, not the temp folder it unpacks to); null in a dev run.
  const appDir = (): string | null => process.env['PORTABLE_EXECUTABLE_DIR'] ?? (app.isPackaged ? dirname(process.execPath) : null)
  handle(Channels.setupFind, () => findInstalls(appDir(), store.get().basaltDir))
  handle(Channels.setupDefaultDir, () => defaultInstallDir(appDir()))
  handle(Channels.setupInstallBasalt, async (_e, dir: string) => {
    await runTask('setup', (r) => installBasalt(dir, r))
    return store.update({ basaltDir: dir })
  })
  handle(Channels.setupSuggestions, () => modelSuggestions(store.get().basaltDir))

  // ---- GPU handoff: what is running now
  handle(Channels.runningPrograms, () => runningPrograms(svc.gpu.latest[0]?.memTotalMib ?? null))

  // ---- basaltctl's own updates
  const appUpdateCheck = (): ReturnType<typeof checkAppUpdate> => checkAppUpdate(app.getVersion(), store.get().app.previewUpdates)
  handle(Channels.appUpdateCheck, appUpdateCheck)
  handle(Channels.appUpdateDownload, async () => {
    const check = await appUpdateCheck()
    if (!check.newer || !check.latest) throw new Error(check.error ?? 'basaltctl is up to date.')
    await runTask('app-update', (r) => downloadAppUpdate(check.latest as AppRelease, r))
    log.info('app.update_downloaded', check.latest.version)
    return appUpdateCheck()
  })
  handle(Channels.appUpdateRestart, async () => {
    // A running profile starts again in the new version.
    const s = server.getState()
    const resume = s.status === 'ready' || s.status === 'starting' ? s.profileId : null
    await scheduleSwap(relaunchArgs(process.argv, resume))
    app.quit()
  })

  // ---- Updates
  const installedVersion = async (dir: string): Promise<string> => {
    const v = (await inspectBasalt(dir)).version
    if (!v) throw new Error('Cannot tell which Basalt version is installed: basalt.exe --version did not run.')
    return v.replace(/^v/i, '')
  }
  handle(Channels.updatesCheck, async () => {
    const dir = store.get().basaltDir
    const v = dir ? (await inspectBasalt(dir)).version : null
    return checkUpdates(v ? v.replace(/^v/i, '') : null)
  })
  handle(Channels.updatesInstall, async (_e, version: string) => {
    const dir = requireBasaltDir(store.get())
    const check = await checkUpdates(null)
    const release = check.releases.find((r) => r.version === version)
    if (!release) throw new Error(check.error ?? `Release ${version} not found.`)
    return withServerStopped(`installing Basalt ${version}`, async () => {
      const installed = await installedVersion(dir)
      return runTask('update', (r) => installRelease(dir, release, installed, r))
    })
  })
  handle(Channels.updatesRollback, async () => {
    const dir = requireBasaltDir(store.get())
    return withServerStopped('going back to the previous Basalt', async () => {
      const installed = await installedVersion(dir)
      return runTask('update', (r) => rollback(dir, installed, r))
    })
  })
  handle(Channels.updatesPrevious, async () => {
    const dir = store.get().basaltDir
    return dir ? previousInstall(dir) : null
  })

  // ---- Energy
  handle(Channels.energySummary, () => meter.summary())
  handle(Channels.energyHours, (_e, since: string) => meter.hours(String(since)))
  handle(Channels.energyReset, async () => {
    meter.clearPending()
    return store.update({ energyHours: [] })
  })
  handle(Channels.energyPrices, (_e, refresh) => prices.get(Boolean(refresh)))
  handle(Channels.energyRate, (_e, code) => fetchUsdRate(String(code), (url) => net.fetch(url, { cache: 'no-store' } as RequestInit)))
  handle(Channels.energyPower, (_e, since: number) => meter.power(Number(since) || 0))
  handle(Channels.cpuSensor, async () => {
    const status = await serviceStatus()
    const reading = cpuSensor.latest()
    return {
      available: existsSync(join(sensorsDir, 'basaltctl-sensors.exe')),
      installed: status.installed,
      running: status.running,
      watts: reading && reading.packageW !== null ? reading.packageW + (reading.dramW ?? 0) : null,
      vendor: reading?.vendor ?? null,
      error: reading?.error ?? null,
      outdated: reading !== null && reading.version !== SENSOR_VERSION
    }
  })
  handle(Channels.cpuSensorInstall, async () => {
    const r = await runSensorSetup(sensorsDir, 'install')
    log.info('cpu-sensor.install', r.ok ? 'CPU sensor installed' : r.cancelled ? 'CPU sensor install declined' : 'CPU sensor install failed', { error: r.error })
    if (r.ok) cpuSensor.retryNow()
    return r
  })
  handle(Channels.cpuSensorUninstall, async () => {
    const r = await runSensorSetup(sensorsDir, 'uninstall')
    log.info('cpu-sensor.uninstall', r.ok ? 'CPU sensor removed' : r.cancelled ? 'CPU sensor removal declined' : 'CPU sensor removal failed', { error: r.error })
    if (r.ok) meter.onCpuWatts(null, Date.now())
    return r
  })

  // ---- GPU power limit
  handle(Channels.gpuPower, () => readPowerLimits())
  handle(Channels.gpuPowerAlerts, () => svc.power.alerts())
  handle(Channels.gpuPowerSet, async (_e, changes: Record<string, number | null>): Promise<PowerLimitResult> => {
    const fail = (error: string): PowerLimitResult => ({ ok: false, cancelled: false, error })
    const smi = systemSmi()
    if (!smi) return fail('nvidia-smi is not in Windows\\System32, where the NVIDIA driver puts it. Install or repair the NVIDIA driver.')
    const cards = await readPowerLimits()
    const limits = { ...store.get().gpuPower.limits }
    const set: { uuid: string; watts: number }[] = []
    for (const [uuid, watts] of Object.entries(changes ?? {})) {
      const card = cards.find((c) => c.uuid === uuid)
      if (!card) return fail('That GPU is not there any more.')
      if (!card.adjustable || card.minW === null || card.maxW === null) return fail(`The driver does not let the ${card.name}'s power limit be changed.`)
      const target = watts ?? card.defaultW
      if (target === null || !Number.isFinite(target)) return fail(`The driver does not report the ${card.name}'s default limit.`)
      if (target < card.minW || target > card.maxW) return fail(`The ${card.name} takes ${card.minW} to ${card.maxW} W.`)
      set.push({ uuid, watts: target })
      if (watts === null) delete limits[uuid]
      else limits[uuid] = target
    }
    const r = await runLimitScript(smi, set, Object.entries(limits).map(([uuid, w]) => ({ uuid, watts: w })))
    log.info('gpu-power.set', r.ok ? 'Power limit set' : r.cancelled ? 'Power limit declined at the prompt' : 'Setting the power limit failed', { set, error: r.error })
    if (r.ok) await store.mutate((s) => ({ ...s, gpuPower: { ...s.gpuPower, limits } }))
    return r
  })

  // ---- Clients
  handle(Channels.clientsInfo, () => clientsInfo(store.get(), server.getState()))
  handle(Channels.clientsTest, async () => {
    const info = clientsInfo(store.get(), server.getState())
    if (!info?.running) return { ok: false, reply: '', ttftMs: null, totalMs: 0, outputTokens: null, tokensPerSecond: null, error: 'Basalt is not running.' }
    return testClient(info.port, info.alias, info.apiKey)
  })

  // ---- Models
  handle(Channels.modelsScan, () => {
    const s = store.get()
    return scanPacks([...(s.basaltDir ? [s.basaltDir] : []), ...s.models.extraDirs], s.models.extraFiles, s.profiles, s.models.repos, s.models.checksums)
  })
  handle(Channels.modelsVerify, (_e, path: string) => runTask('verify', (r) => verifyPack(path, store.get().models.checksums, r)))
  handle(Channels.modelsCheckRemote, (_e, path: string) => {
    const s = store.get()
    const repo = Object.entries(s.models.repos).find(([k]) => k.toLowerCase() === path.toLowerCase())?.[1]
    if (!repo) throw new Error('Set the Hugging Face repository for this file first.')
    return checkRemote(path, repo, s.models.checksums)
  })

  // ---- Hugging Face downloads (Electron's net.fetch follows the system proxy settings)
  let download: AbortController | null = null
  // no-store: net.fetch goes through Chromium's HTTP cache, which kept 401 MB of a short test
  // download's ranges in AppData; a 44 GB model would be stored twice.
  const fetchFn = (url: string, init?: RequestInit): Promise<Response> => net.fetch(url, { ...init, cache: 'no-store' } as RequestInit)
  handle(Channels.modelsLookup, async (_e, link: string): Promise<HfLookup> => {
    const parsed = parseHfLink(link)
    if (!parsed) throw new Error('That is not a Hugging Face model link. Paste e.g. https://huggingface.co/owner/name or owner/name.')
    const repo = await describeRepo(parsed, fetchFn, await hfToken())
    const s = store.get()
    const base = s.basaltDir ?? join(process.env['USERPROFILE'] ?? '.', 'BasaltModels')
    const defaultDir = join(base, 'models', repo.repo.split('/')[1] ?? repo.repo)
    const partial: Record<string, number> = {}
    for (const p of repo.packs) {
      const got = await partialBytes(join(defaultDir, basename(p.path)), fileUrl(repo.repo, repo.revision, p.path), p.bytes)
      if (got) partial[p.path] = got
    }
    return { repo, defaultDir, partial }
  })
  // Downloads live here, not in a page: one runs at a time, and every started one is kept in the settings
  // until it finishes or is discarded, so switching pages, closing the app or a crash never loses it.
  let runningKey: string | null = null
  const lastErrors = new Map<string, string>()
  const keyOf = (req: DownloadRequest): string => join(req.destDir, basename(req.pack.path)).toLowerCase()
  const forget = (key: string): Promise<Settings> =>
    store.mutate((s) => ({ ...s, models: { ...s.models, downloads: s.models.downloads.filter((d) => keyOf(d) !== key) } }))

  const startDownload = async (req: DownloadRequest): Promise<string> => {
    if (download) throw new Error('A download is already running: see Downloads on the Models page.')
    const key = keyOf(req)
    const abort = new AbortController()
    download = abort
    runningKey = key
    lastErrors.delete(key)
    await store.mutate((s) => ({ ...s, models: { ...s.models, downloads: [...s.models.downloads.filter((d) => keyOf(d) !== key), req] } }))
    const t0 = Date.now()
    const about = { repo: req.repo, file: req.pack.path, bytes: req.pack.bytes }
    const from = await partialBytes(join(req.destDir, basename(req.pack.path)), fileUrl(req.repo, req.revision, req.pack.path), req.pack.bytes).catch(() => 0)
    log.info('download.start', `${req.repo} ${req.pack.path}`, { ...about, resumeFrom: from })
    try {
      const token = req.gated ? await hfToken() : null
      const path = await runTask('download', (r) => downloadPack(req, fetchFn, token, r, abort.signal))
      const s = (Date.now() - t0) / 1000
      log.info('download.done', `${req.repo} ${req.pack.path}`, { ...about, seconds: Math.round(s), mbPerSecond: Math.round(((req.pack.bytes - from) / 1e6 / s) * 10) / 10 })
      await store.mutate((s) => {
        const searched = [s.basaltDir, ...s.models.extraDirs].filter(Boolean).some((d) => path.toLowerCase().startsWith(`${(d as string).toLowerCase()}\\`))
        const added = req.addStarterProfiles ? starterProfiles(path, randomUUID) : []
        return {
          ...s,
          models: {
            ...s.models,
            extraDirs: searched ? s.models.extraDirs : [...s.models.extraDirs, req.destDir],
            repos: { ...s.models.repos, [path]: req.repo },
            checksums: { ...s.models.checksums, [path]: req.pack.sha256 },
            downloads: s.models.downloads.filter((d) => keyOf(d) !== key)
          },
          profiles: [...s.profiles, ...added],
          activeProfileId: s.activeProfileId ?? added[0]?.id ?? null
        }
      })
      return path
    } catch (error) {
      // Paused or failed: the record stays, so it can be resumed from where it stopped.
      const message = (error as Error).message
      if (error instanceof DownloadCancelled) {
        log.info('download.paused', `${req.repo} ${req.pack.path}`, { ...about, seconds: Math.round((Date.now() - t0) / 1000) })
      } else {
        lastErrors.set(key, message)
        log.error('download.failed', message, { ...about, seconds: Math.round((Date.now() - t0) / 1000) })
      }
      throw new Error(message)
    } finally {
      download = null
      runningKey = null
    }
  }

  handle(Channels.modelsDownload, (_e, req: DownloadRequest) => startDownload(req))
  handle(Channels.modelsDownloadPause, () => download?.abort())
  handle(Channels.modelsDownloads, async (): Promise<DownloadStatus[]> => {
    const out: DownloadStatus[] = []
    for (const req of store.get().models.downloads) {
      const key = keyOf(req)
      const dest = join(req.destDir, basename(req.pack.path))
      out.push({
        key, request: req, running: key === runningKey,
        doneBytes: await partialBytes(dest, fileUrl(req.repo, req.revision, req.pack.path), req.pack.bytes),
        error: lastErrors.get(key) ?? null
      })
    }
    return out
  })
  handle(Channels.modelsDownloadResume, (_e, key: string) => {
    const req = store.get().models.downloads.find((d) => keyOf(d) === key)
    if (!req) throw new Error('That download is no longer in the list.')
    return startDownload(req)
  })
  handle(Channels.modelsDownloadDiscard, async (_e, key: string) => {
    const req = store.get().models.downloads.find((d) => keyOf(d) === key)
    if (runningKey === key && download) {
      download.abort()
      // Let the running download close its file before it is deleted.
      for (let i = 0; i < 50 && runningKey === key; i++) await new Promise((r) => setTimeout(r, 100))
    }
    if (req) await discardPartial(join(req.destDir, basename(req.pack.path)))
    lastErrors.delete(key)
    await forget(key)
  })
  handle(Channels.modelsAddFile, async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Add a .basalt model file', properties: ['openFile' as const], filters: [{ name: 'Basalt model', extensions: ['basalt'] }] }
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = r.canceled ? null : r.filePaths[0]
    if (!path) return store.get()
    return store.mutate((s) => ({ ...s, models: { ...s.models, extraFiles: [...new Set([...s.models.extraFiles, path])] } }))
  })
  handle(Channels.diskFree, async (_e, path: string) => {
    // The folder may not exist yet: ask about the nearest one that does.
    for (let dir = path; ; dir = dirname(dir)) {
      try {
        const s = await statfs(dir)
        return s.bavail * s.bsize
      } catch {
        if (dirname(dir) === dir) return null
      }
    }
  })
  handle(Channels.modelsRemoveFile, (_e, path: string) =>
    store.mutate((s) => ({ ...s, models: { ...s.models, extraFiles: s.models.extraFiles.filter((f) => f.toLowerCase() !== path.toLowerCase()) } }))
  )

  // ---- Benchmarks
  handle(Channels.benchRun, async (_e, profileId: string) => {
    const s = store.get()
    const dir = requireBasaltDir(s)
    const profile = s.profiles.find((p) => p.id === profileId)
    if (!profile) throw new Error('That profile no longer exists.')
    if (benchAbort) throw new Error('A benchmark is already running.')
    const abort = new AbortController()
    benchAbort = abort
    try {
      return await withServerStopped(`benchmarking "${profile.name}"`, async () => {
        const version = (await inspectBasalt(dir)).version
        const result = await runTask('bench', (r) => runBench(dir, profile, version, r, abort.signal))
        await store.mutate((cur) => ({ ...cur, benchmarks: [result, ...cur.benchmarks].slice(0, 100) }))
        return result
      })
    } finally {
      benchAbort = null
    }
  })
  handle(Channels.benchCancel, () => benchAbort?.abort())

  // ---- System
  handle(Channels.appSystem, () => systemInfo())
  handle(Channels.appSetLoginItem, (_e, enabled: boolean) => {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled, path: loginItemPath(), args: ['--hidden'] })
    return systemInfo()
  })
  handle(Channels.lanKeyRegenerate, () => store.update({ lanKey: newKey() }))
  handle(Channels.makeRoomState, () => svc.makeRoom.getState())

  // ---- Diagnostics and problem reports
  const { diag } = svc
  handle(Channels.diagStatus, () => diag.status())
  handle(Channels.diagInspect, (_e, code: string) => diag.inspect(code))
  handle(Channels.diagEnable, (_e, code: string) => diag.enable(code))
  handle(Channels.diagDisable, () => diag.disable())
  handle(Channels.diagSent, () => diag.sentText())
  ipcMain.on(Channels.diagUiLog, (_e, level: 'info' | 'warn' | 'error', event: string, msg: string, data?: unknown) => {
    if (['info', 'warn', 'error'].includes(level) && /^ui\.[a-z._-]{1,40}$/.test(String(event))) log.log(level, event, String(msg).slice(0, 4000), data)
  })
  handle(Channels.reportBuild, async (_e, input: ProblemReportInput): Promise<ProblemReport> => {
    const s = store.get()
    const state = server.getState()
    const checks = await runChecks({ settings: s, profile: s.profiles.find((p) => p.id === s.activeProfileId) ?? null, gpu: svc.gpu.latest, ownPort: server.isRunning() ? state.port : null, externalPort: state.status === 'external' ? state.port : null })
      .catch((e: Error) => [{ id: 'checks', label: 'Checks', status: 'fail' as const, detail: `Could not run: ${e.message}`, fix: null, fixLabel: null }])
    const parts = {
      input, system: await svc.systemInfo(), settings: s, server: state, runs: server.getRuns().slice(0, 2), checks,
      downloads: s.models.downloads, diag: diag.status(), log: await log.tail(300)
    }
    return buildReport(parts, svc.redact(), Date.now())
  })
  const saveOwner = (event: IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(event.sender)
  handle(Channels.reportSave, async (event, report: ProblemReport) => {
    const options = { title: 'Save the problem report', defaultPath: join(app.getPath('downloads'), report.fileName), filters: [{ name: 'Text', extensions: ['txt'] }] }
    const owner = saveOwner(event)
    const r = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (r.canceled || !r.filePath) return null
    await writeFile(r.filePath, report.text, 'utf8')
    shell.showItemInFolder(r.filePath)
    log.info('report.saved', report.id)
    return r.filePath
  })
  handle(Channels.reportSend, async (_e, report: ProblemReport) => {
    if (!diag.status().on) throw new Error('Diagnostics are off: save the report or open a GitHub issue instead.')
    // The report text is already filtered; the log store takes up to 1 MB per field.
    log.info('report', report.text.split('\n## What happened\n\n')[1]?.split('\n##')[0]?.trim().slice(0, 500) ?? report.id, { id: report.id, text: report.text.slice(0, 900_000) })
    await diag.flushNow()
  })

  return {
    pauseDownload: async () => {
      if (!download) return
      download.abort()
      for (let i = 0; i < 50 && runningKey; i++) await new Promise((r) => setTimeout(r, 100))
    }
  }
}
