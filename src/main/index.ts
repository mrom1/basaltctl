import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, homedir, release, totalmem, version as osVersion } from 'node:os'
import { basename, join } from 'node:path'
import { app, BrowserWindow, net, Notification } from 'electron'
import { APP_ID, DEV_APP_ID } from '@shared/branding'
import { Channels, EventChannels, type GpuSample, type LogLine, type ServerState } from '@shared/ipc'
import { inspectBasalt } from './basalt'
import { Diagnostics, installId } from './diag/diagnostics'
import { Logger, type Level } from './diag/logger'
import { EnergyMeter, mergeHours } from './energy'
import { migrateBasaltFolder, migrateSettingsFile } from './legacy'
import { MakeRoomWatcher } from './makeRoom'
import { GpuSampler } from './gpu'
import { registerIpc } from './ipc'
import { resolveSettingsPath } from './paths'
import { checkAppUpdate, cleanupAfterUpdate, portableExe, updatedFrom } from './selfUpdate'
import { ServerManager } from './server'
import { SettingsStore } from './settingsStore'
import { AppTray, attachCloseToTray } from './tray'
import { broadcast } from './util/broadcast'
import { BasaltPageView } from './view'
import { createMainWindow } from './window'

const devUrl = process.env['ELECTRON_RENDERER_URL']
const startHidden = process.argv.includes('--hidden')

// The single-instance lock and Electron's caches live in the userData folder. A dev run gets its own
// (basaltctl-dev), so it never hands itself to the installed app; --user-data=<dir> gives a test run
// a lock of its own beside both.
const userData = process.argv.find((a) => a.startsWith('--user-data='))?.slice('--user-data='.length)
if (userData) app.setPath('userData', userData)
else if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'basaltctl-dev'))

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let window: BrowserWindow | null = null
  let quitting = false

  const showWindow = (): void => {
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  app.on('second-instance', showWindow)

  // The log starts first, so it sees everything after. It lives in the user's AppData (per PC, also in
  // portable mode); with diagnostics on, its events are also sent (see diag/).
  const dataDir = app.getPath('userData')
  let secrets: () => string[] = () => []
  const log = new Logger({
    dir: join(dataDir, 'logs'), app: 'basaltctl', version: app.getVersion(), install: installId(dataDir), session: randomUUID(),
    redact: () => ({ home: homedir(), secrets: secrets() })
  })
  process.on('uncaughtException', (e) => log.error('app.exception', `${e.name}: ${e.message}`, { stack: e.stack?.split('\n').slice(0, 10).join('\n') }))
  process.on('unhandledRejection', (r) => log.error('app.rejection', r instanceof Error ? `${r.name}: ${r.message}` : String(r), r instanceof Error ? { stack: r.stack?.split('\n').slice(0, 10).join('\n') } : undefined))
  app.on('render-process-gone', (_e, _wc, d) => log.error('app.renderer_gone', d.reason, { exitCode: d.exitCode }))
  app.on('child-process-gone', (_e, d) => log.warn('app.child_gone', `${d.type}: ${d.reason}`, { exitCode: d.exitCode, name: d.name }))

  // A session that never reached a clean quit leaves its marker behind.
  const marker = join(dataDir, 'session.running')
  try {
    if (existsSync(marker)) log.warn('app.unclean_exit', 'The last session ended without quitting (crash, power loss or killed)', { session: readFileSync(marker, 'utf8') })
    writeFileSync(marker, log.session, 'utf8')
  } catch {
    // Only for the log.
  }

  const notify = (title: string, body: string): void => {
    log.info('notify', `${title}: ${body}`)
    if (Notification.isSupported()) new Notification({ title, body }).show()
  }

  app.whenReady().then(async () => {
    app.setAppUserModelId(app.isPackaged ? APP_ID : DEV_APP_ID)

    const location = resolveSettingsPath({
      argv: process.argv, env: process.env, isPackaged: app.isPackaged, execPath: process.execPath, cwd: process.cwd(),
      appData: app.getPath('appData'), fileExists: existsSync
    })
    const store = new SettingsStore(location.path, (s) => broadcast(EventChannels.settingsChanged, s))
    secrets = () => [store.get().lanKey ?? ''].filter(Boolean)
    // Carry over what the app left on disk while it was called BasaltDeck; a failure is a warning, not a stop.
    const migrationWarnings: string[] = []
    await migrateSettingsFile(location.path).catch((e: Error) => migrationWarnings.push(`Could not carry over the old settings file: ${e.message}`))
    const warnings = [...migrationWarnings, ...(await store.load())]
    const basaltDir = store.get().basaltDir
    if (basaltDir) await migrateBasaltFolder(basaltDir).catch((e: Error) => warnings.push(`Could not rename the old basaltdeck folder in ${basaltDir}: ${e.message}`))

    let view: BasaltPageView | null = null
    let tray: AppTray | null = null

    for (const w of warnings) log.warn('settings.warning', w)

    const systemInfo = async (): Promise<Record<string, unknown>> => {
      const s = store.get()
      const basalt = s.basaltDir ? await inspectBasalt(s.basaltDir).then((b) => b.version ?? `not runnable: ${b.error}`, (e: Error) => e.message) : 'no folder set'
      const cpu = cpus()
      return {
        basaltctl: app.getVersion(), basalt, windows: `${osVersion()} (${release()})`, arch: process.arch,
        electron: process.versions.electron, cpu: `${cpu[0]?.model.trim() ?? 'unknown'} x${cpu.length}`, ramGb: Math.round(totalmem() / 2 ** 30),
        gpu: gpu.latest.map((g) => `${g.name} ${Math.round(g.memTotalMib / 1024)} GB`).join(', ') || 'unknown',
        portable: location.portable, packaged: app.isPackaged, locale: app.getLocale(), profiles: s.profiles.length,
        activeProfile: s.profiles.find((p) => p.id === s.activeProfileId)?.name ?? null
      }
    }

    const diag = new Diagnostics({
      dir: dataDir, app: 'basaltctl', logger: log, systemInfo,
      fetch: (url, init) => net.fetch(url, { ...init, cache: 'no-store' } as unknown as RequestInit),
      onChange: (s) => broadcast(EventChannels.diagChanged, s)
    })

    // Server: every status change, and Basalt's output line by line.
    let lastStatus: ServerState['status'] | null = null
    const logState = (st: ServerState): void => {
      if (st.status === lastStatus) return
      lastStatus = st.status
      const data = {
        profile: st.profileName, port: st.port, reason: st.reason, exitCode: st.exitCode, error: st.error,
        loadSeconds: st.status === 'ready' && st.readyAt && st.startedAt ? Math.round((st.readyAt - st.startedAt) / 100) / 10 : undefined
      }
      log.log(st.status === 'failed' ? 'error' : 'info', `server.${st.status}`, st.error ?? `${st.status}${st.profileName ? ` (${st.profileName})` : ''}`, data)
    }
    const lineLevel = (l: LogLine): Level =>
      /\b(error|traceback|exception|fatal|failed|out of memory)\b/i.test(l.text) ? 'error' : /\bwarn(ing)?\b/i.test(l.text) ? 'warn' : 'info'
    const logLines = (lines: LogLine[]): void => {
      for (const l of lines) log.log(lineLevel(l), l.stream === 'app' ? 'server.note' : `basalt.${l.stream}`, l.text)
    }
    // GPU readings: once a minute with diagnostics on, every 10 minutes otherwise.
    let lastGpuLog = 0
    const logGpu = (samples: GpuSample[]): void => {
      const now = Date.now()
      if (now - lastGpuLog < (diag.status().on ? 60_000 : 600_000) || !samples.length) return
      lastGpuLog = now
      log.info('gpu.sample', samples.map((g) => `${g.memUsedMib}/${g.memTotalMib} MiB, ${g.utilPct ?? '?'}%, ${g.powerW ?? '?'} W`).join('; '),
        samples.map(({ index, name, memUsedMib, memTotalMib, utilPct, powerW, tempC }) => ({ index, name, memUsedMib, memTotalMib, utilPct, powerW, tempC })))
    }

    const server = new ServerManager({
      getSettings: () => store.get(),
      onState: (state) => {
        logState(state)
        broadcast(Channels.serverState, state)
        const ready = state.status === 'ready' || state.status === 'external'
        view?.setTarget(ready ? state.port : null, state.apiKey)
        tray?.update(state)
      },
      onLog: (lines) => {
        logLines(lines)
        broadcast(Channels.serverLog, lines)
      },
      notify
    })

    const meter = new EnergyMeter({
      getSettings: () => store.get(),
      saveHours: async (hours) => {
        await store.mutate((s) => ({ ...s, energyHours: mergeHours(s.energyHours, hours) }))
      },
      running: () => {
        const s = server.getState()
        if (s.status !== 'ready' && s.status !== 'starting' && s.status !== 'external') return null
        const profile = store.get().profiles.find((p) => p.id === s.profileId)
        return s.port === null ? null : { port: s.port, apiKey: s.apiKey, gpu: profile?.gpu ?? 0, source: `${s.status === 'external' ? 'external' : s.profileId}@${s.port}` }
      }
    })

    const gpu = new GpuSampler((samples) => {
      logGpu(samples)
      broadcast(Channels.gpuSample, samples)
      meter.onGpuSamples(samples)
    })

    const makeRoom = new MakeRoomWatcher(() => store.get(), server, (m) => broadcast(EventChannels.makeRoomChanged, m), notify)

    const ipc = registerIpc({
      store, server, gpu, meter, makeRoom, view: () => view, portable: location.portable, warnings,
      log, diag, systemInfo, redact: () => ({ home: homedir(), secrets: secrets() })
    })
    diag.init()
    // After the first GPU reading, so the GPU is known.
    setTimeout(() => void systemInfo().then((info) => log.info('app.start', `basaltctl ${app.getVersion()} started`, info)), 3000)

    window = createMainWindow(devUrl, !startHidden)
    view = new BasaltPageView(window)
    attachCloseToTray(window, () => store.get().app.closeToTray, () => quitting)

    tray = new AppTray({
      show: showWindow,
      start: () => {
        const id = store.get().activeProfileId
        if (id) void server.start(id)
      },
      stop: () => void server.stop(),
      quit: () => app.quit(),
      activeProfileName: () => {
        const s = store.get()
        return s.profiles.find((p) => p.id === s.activeProfileId)?.name ?? null
      }
    })

    gpu.start()
    meter.start()
    makeRoom.start()
    server.startExternalPoll()

    const s = store.get()
    // After a self-update the profile that ran before comes back; otherwise the autostart setting decides.
    const resume = process.argv.find((a) => a.startsWith('--resume-profile='))?.slice('--resume-profile='.length)
    if (resume && s.profiles.some((p) => p.id === resume)) void server.start(resume, 'back after updating basaltctl')
    else if (s.app.autoStart && s.activeProfileId) void server.start(s.activeProfileId, 'started with basaltctl')

    // After an update that gave the exe the new release's name, "start with Windows" still points at the
    // old name: it moves over.
    const previousExe = updatedFrom(process.argv)
    const newExe = portableExe()
    if (previousExe && newExe && previousExe.toLowerCase() !== newExe.toLowerCase()) {
      log.info('app.renamed', 'The update gave the exe the new version\'s name', { from: basename(previousExe), to: basename(newExe) })
      const before = { path: previousExe, args: ['--hidden'] }
      if (app.getLoginItemSettings(before).openAtLogin) {
        app.setLoginItemSettings({ ...before, openAtLogin: false })
        app.setLoginItemSettings({ openAtLogin: true, path: newExe, args: ['--hidden'] })
      }
    }
    void cleanupAfterUpdate(previousExe)
    if (s.app.checkAppUpdates) {
      setTimeout(() => {
        void checkAppUpdate(app.getVersion(), store.get().app.previewUpdates).then((u) => {
          if (u.newer) broadcast(EventChannels.appUpdate, u)
        })
      }, 8000)
    }

    app.on('before-quit', (event) => {
      if (quitting) return
      quitting = true
      event.preventDefault()
      makeRoom.stop()
      gpu.stop()
      // A running download is paused, so its progress record is current and it resumes next time.
      const done = Promise.all([meter.dispose(), server.dispose(), ipc.pauseDownload(), diag.flushNow()])
      void Promise.race([done, new Promise((r) => setTimeout(r, 12_000))]).finally(() => {
        log.info('app.quit', 'basaltctl quit')
        // What is still queued is sent at the next start.
        diag.dispose()
        log.flush(true)
        rmSync(marker, { force: true })
        tray?.destroy()
        app.quit()
      })
    })
  })

  app.on('window-all-closed', () => app.quit())
}
