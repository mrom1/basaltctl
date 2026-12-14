import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, rm, statfs } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, shell } from 'electron'
import { Channels, type AppInfo, type AppRelease, type DownloadRequest, type DownloadStatus, type HfLookup, type SystemInfo, type TaskProgress, type ViewBounds } from '@shared/ipc'
import { ProfileSchema, type Profile, type Settings, type SettingsPatch } from '@shared/settings'
import { inspectBasalt } from './basalt'
import { runBench } from './bench'
import { runChecks } from './checks'
import { clientsInfo, testClient } from './clients'
import type { EnergyMeter } from './energy'
import { installFfmpeg, installVenv, type Report } from './fixes'
import { gpuProcesses, runningPrograms, type GpuSampler } from './gpu'
import { checkAppUpdate, downloadAppUpdate, relaunchArgs, scheduleSwap } from './selfUpdate'
import { describeRepo, fileUrl, hfToken, parseHfLink } from './hf'
import { defaultInstallDir, findInstalls, installBasalt, installCudaRuntime, installVcRuntime, modelSuggestions } from './install'
import type { MakeRoomWatcher } from './makeRoom'
import { checkRemote, downloadPack, scanPacks, verifyPack } from './models'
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
  makeRoom: MakeRoomWatcher
  view: () => BasaltPageView | null
  portable: boolean
  warnings: string[]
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

export function registerIpc(svc: Services): IpcHandle {
  const { store, server, meter } = svc
  let benchAbort: AbortController | null = null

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

  ipcMain.handle(Channels.appInfo, (): AppInfo => ({ version: app.getVersion(), settingsPath: store.path, portable: svc.portable, warnings: svc.warnings }))
  ipcMain.handle(Channels.settingsGet, () => store.get())
  ipcMain.handle(Channels.settingsUpdate, (_e, patch: SettingsPatch) => store.update(patch))

  ipcMain.handle(Channels.dialogPickFolder, async (event, title: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title, properties: ['openDirectory' as const] }
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle(Channels.dialogPickFile, async (event, title: string, extensions: string[]) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title, properties: ['openFile' as const], filters: [{ name: extensions.join(', '), extensions }] }
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle(Channels.basaltInspect, (_e, dir: string) => inspectBasalt(dir))
  ipcMain.handle(Channels.clipboardWrite, (_e, text: string) => clipboard.writeText(text))
  ipcMain.handle(Channels.openExternal, (_e, url: string) => (/^https?:\/\//.test(url) ? shell.openExternal(url) : undefined))
  ipcMain.handle(Channels.openPath, async (_e, path: string) => {
    await shell.openPath(path)
  })

  // ---- Profiles
  ipcMain.handle(Channels.profilesSave, (_e, input: Profile) => {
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
  ipcMain.handle(Channels.profilesDelete, async (_e, id: string) => {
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
  ipcMain.handle(Channels.profilesStarters, (_e, modelPath: string) =>
    store.mutate((s) => {
      const added = starterProfiles(modelPath, randomUUID)
      return { ...s, profiles: [...s.profiles, ...added], activeProfileId: s.activeProfileId ?? added[0]?.id ?? null }
    })
  )
  ipcMain.handle(Channels.profilesImport, async (_e, path: string) => {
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
  ipcMain.handle(Channels.profilesConfigPreview, (_e, input: Profile) => {
    const parsed = ProfileSchema.safeParse(input)
    return parsed.success ? serializeConfig(buildBasaltConfig(parsed.data)) : `Not valid yet:\n${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n')}`
  })

  // ---- Server
  ipcMain.handle(Channels.serverState, () => server.getState())
  ipcMain.handle(Channels.serverStart, async (_e, profileId: string) => {
    await store.update({ activeProfileId: profileId })
    return server.start(profileId)
  })
  ipcMain.handle(Channels.serverStop, () => server.stop())
  ipcMain.handle(Channels.serverRestart, () => server.restart())
  ipcMain.handle(Channels.serverStopExternal, () => server.stopExternal())
  ipcMain.handle(Channels.serverGetLog, () => server.getLog())
  ipcMain.handle(Channels.serverRuns, () => server.getRuns())
  ipcMain.on(Channels.viewBounds, (_e, bounds: ViewBounds) => svc.view()?.setBounds(bounds))
  ipcMain.on(Channels.viewReload, () => svc.view()?.reload())

  // ---- GPU
  ipcMain.handle(Channels.gpuProcesses, () => gpuProcesses(svc.gpu.latest[0]?.memTotalMib ?? null))

  // ---- Checks and fixes
  ipcMain.handle(Channels.checksRun, (_e, profileId: string | null) => {
    const s = store.get()
    const state = server.getState()
    return runChecks({
      settings: s,
      profile: s.profiles.find((p) => p.id === profileId) ?? null,
      gpu: svc.gpu.latest,
      ownPort: server.isRunning() ? state.port : null
    })
  })
  ipcMain.handle(Channels.checksFix, async (_e, fix: string) => {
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
  ipcMain.handle(Channels.setupFind, () => findInstalls(appDir(), store.get().basaltDir))
  ipcMain.handle(Channels.setupDefaultDir, () => defaultInstallDir(appDir()))
  ipcMain.handle(Channels.setupInstallBasalt, async (_e, dir: string) => {
    await runTask('setup', (r) => installBasalt(dir, r))
    return store.update({ basaltDir: dir })
  })
  ipcMain.handle(Channels.setupSuggestions, () => modelSuggestions(store.get().basaltDir))

  // ---- GPU handoff: what is running now
  ipcMain.handle(Channels.runningPrograms, () => runningPrograms(svc.gpu.latest[0]?.memTotalMib ?? null))

  // ---- basaltctl's own updates
  ipcMain.handle(Channels.appUpdateCheck, () => checkAppUpdate(app.getVersion()))
  ipcMain.handle(Channels.appUpdateDownload, async () => {
    const check = await checkAppUpdate(app.getVersion())
    if (!check.newer || !check.latest) throw new Error(check.error ?? 'basaltctl is up to date.')
    await runTask('app-update', (r) => downloadAppUpdate(check.latest as AppRelease, r))
    return checkAppUpdate(app.getVersion())
  })
  ipcMain.handle(Channels.appUpdateRestart, async () => {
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
  ipcMain.handle(Channels.updatesCheck, async () => {
    const dir = store.get().basaltDir
    const v = dir ? (await inspectBasalt(dir)).version : null
    return checkUpdates(v ? v.replace(/^v/i, '') : null)
  })
  ipcMain.handle(Channels.updatesInstall, async (_e, version: string) => {
    const dir = requireBasaltDir(store.get())
    const check = await checkUpdates(null)
    const release = check.releases.find((r) => r.version === version)
    if (!release) throw new Error(check.error ?? `Release ${version} not found.`)
    return withServerStopped(`installing Basalt ${version}`, async () => {
      const installed = await installedVersion(dir)
      return runTask('update', (r) => installRelease(dir, release, installed, r))
    })
  })
  ipcMain.handle(Channels.updatesRollback, async () => {
    const dir = requireBasaltDir(store.get())
    return withServerStopped('going back to the previous Basalt', async () => {
      const installed = await installedVersion(dir)
      return runTask('update', (r) => rollback(dir, installed, r))
    })
  })
  ipcMain.handle(Channels.updatesPrevious, async () => {
    const dir = store.get().basaltDir
    return dir ? previousInstall(dir) : null
  })

  // ---- Energy
  ipcMain.handle(Channels.energySummary, () => meter.summary())
  ipcMain.handle(Channels.energyReset, async () => {
    meter.clearPending()
    return store.update({ energyHours: [] })
  })

  // ---- Clients
  ipcMain.handle(Channels.clientsInfo, () => clientsInfo(store.get(), server.getState()))
  ipcMain.handle(Channels.clientsTest, async () => {
    const info = clientsInfo(store.get(), server.getState())
    if (!info?.running) return { ok: false, reply: '', ttftMs: null, totalMs: 0, outputTokens: null, tokensPerSecond: null, error: 'Basalt is not running.' }
    return testClient(info.port, info.alias, info.apiKey)
  })

  // ---- Models
  ipcMain.handle(Channels.modelsScan, () => {
    const s = store.get()
    return scanPacks([...(s.basaltDir ? [s.basaltDir] : []), ...s.models.extraDirs], s.models.extraFiles, s.profiles, s.models.repos, s.models.checksums)
  })
  ipcMain.handle(Channels.modelsVerify, (_e, path: string) => runTask('verify', (r) => verifyPack(path, store.get().models.checksums, r)))
  ipcMain.handle(Channels.modelsCheckRemote, (_e, path: string) => {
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
  ipcMain.handle(Channels.modelsLookup, async (_e, link: string): Promise<HfLookup> => {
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
    try {
      const token = req.gated ? await hfToken() : null
      const path = await runTask('download', (r) => downloadPack(req, fetchFn, token, r, abort.signal))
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
      if (!(error instanceof DownloadCancelled)) lastErrors.set(key, (error as Error).message)
      throw new Error((error as Error).message)
    } finally {
      download = null
      runningKey = null
    }
  }

  ipcMain.handle(Channels.modelsDownload, (_e, req: DownloadRequest) => startDownload(req))
  ipcMain.handle(Channels.modelsDownloadPause, () => download?.abort())
  ipcMain.handle(Channels.modelsDownloads, async (): Promise<DownloadStatus[]> => {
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
  ipcMain.handle(Channels.modelsDownloadResume, (_e, key: string) => {
    const req = store.get().models.downloads.find((d) => keyOf(d) === key)
    if (!req) throw new Error('That download is no longer in the list.')
    return startDownload(req)
  })
  ipcMain.handle(Channels.modelsDownloadDiscard, async (_e, key: string) => {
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
  ipcMain.handle(Channels.modelsAddFile, async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Add a .basalt model file', properties: ['openFile' as const], filters: [{ name: 'Basalt model', extensions: ['basalt'] }] }
    const r = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = r.canceled ? null : r.filePaths[0]
    if (!path) return store.get()
    return store.mutate((s) => ({ ...s, models: { ...s.models, extraFiles: [...new Set([...s.models.extraFiles, path])] } }))
  })
  ipcMain.handle(Channels.diskFree, async (_e, path: string) => {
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
  ipcMain.handle(Channels.modelsRemoveFile, (_e, path: string) =>
    store.mutate((s) => ({ ...s, models: { ...s.models, extraFiles: s.models.extraFiles.filter((f) => f.toLowerCase() !== path.toLowerCase()) } }))
  )

  // ---- Benchmarks
  ipcMain.handle(Channels.benchRun, async (_e, profileId: string) => {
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
  ipcMain.handle(Channels.benchCancel, () => benchAbort?.abort())

  // ---- System
  ipcMain.handle(Channels.appSystem, () => systemInfo())
  ipcMain.handle(Channels.appSetLoginItem, (_e, enabled: boolean) => {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled, path: loginItemPath(), args: ['--hidden'] })
    return systemInfo()
  })
  ipcMain.handle(Channels.lanKeyRegenerate, () => store.update({ lanKey: newKey() }))
  ipcMain.handle(Channels.makeRoomState, () => svc.makeRoom.getState())

  return {
    pauseDownload: async () => {
      if (!download) return
      download.abort()
      for (let i = 0; i < 50 && runningKey; i++) await new Promise((r) => setTimeout(r, 100))
    }
  }
}
