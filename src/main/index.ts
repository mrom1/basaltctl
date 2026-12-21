import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { cpus, homedir, release, totalmem, version as osVersion } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { app, BrowserWindow, net, Notification } from 'electron'
import { APP_ID, DEV_APP_ID } from '@shared/branding'
import { Channels, EventChannels, type GpuSample, type LogLine, type PowerMinute, type ServerState } from '@shared/ipc'
import { inspectBasalt } from './basalt'
import { Diagnostics, installId } from './diag/diagnostics'
import { Logger, type Level } from './diag/logger'
import { CpuSensorClient } from './cpuSensor'
import { EnergyMeter, mergeHours } from './energy'
import { migrateBasaltFolder, migrateSettingsFile } from './legacy'
import { listProcesses, MakeRoomWatcher } from './makeRoom'
import { GpuSampler, gpuProcesses, vramByProgram } from './gpu'
import { PowerWatch } from './powerLimit'
import { processTreeRamMib, ramMib } from './util/memory'
import { registerIpc } from './ipc'
import { resolveSettingsPath } from './paths'
import { checkAppUpdate, cleanupAfterUpdate, portableExe, relaunchArgs, rightName, scheduleRename, updatedFrom } from './selfUpdate'
import { checkUpdates } from './updates'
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

    // An exe that an older basaltctl updated keeps that version's release name (basaltctl-0.1.0-portable.exe running
    // 0.3.0): it renames itself once, at the start, before anything runs. A helper renames it after this process
    // and its launcher have exited and starts it again under the new name (start with Windows moves along, see
    // --updated-from below). When the rename fails, it is not tried again for that path.
    const exe = portableExe()
    const renameSkip = join(dataDir, 'rename-failed.txt')
    if (exe && process.argv.includes('--rename-failed')) {
      log.warn('app.rename_failed', 'The exe could not be renamed to its version; keeping its name', { exe: basename(exe) })
      writeFileSync(renameSkip, exe, 'utf8')
    }
    const target = exe ? rightName(exe, app.getVersion()) : null
    const skipped = existsSync(renameSkip) && readFileSync(renameSkip, 'utf8') === exe
    if (exe && target && !skipped && !process.argv.includes('--rename-failed')) {
      try {
        await scheduleRename(target, relaunchArgs(process.argv, null))
        log.info('app.rename', `Renaming ${basename(exe)} to ${basename(target)}`)
        log.flush(true)
        rmSync(marker, { force: true })
        quitting = true
        app.quit()
        return
      } catch (e) {
        log.warn('app.rename_failed', (e as Error).message)
      }
    }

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

    // What a profile uses: the card's VRAM before Basalt started against it once loaded, and the RAM of
    // Basalt's processes. Only for starts with the profile's own settings; shown on the Profiles page and
    // used by GPU handoff to judge how much it can give.
    const cardOf = (index: number): GpuSample | undefined => gpu.latest.find((g) => g.index === index) ?? gpu.latest[0]
    let vramBefore: { profileId: string; mib: number } | null = null
    const measure = (state: ServerState): void => {
      const profile = store.get().profiles.find((p) => p.id === state.profileId)
      if (!profile || state.adjusted) return
      if (state.status === 'starting' && state.pid && !vramBefore) {
        const card = cardOf(profile.gpu)
        if (card) vramBefore = { profileId: profile.id, mib: card.memUsedMib }
      }
      if (state.status === 'ready' && vramBefore?.profileId === profile.id && state.pid) {
        const before = vramBefore.mib
        const pid = state.pid
        vramBefore = null
        // Basalt settles a few seconds after it reports ready.
        setTimeout(() => {
          void (async () => {
            const now = server.getState()
            const card = cardOf(profile.gpu)
            if (now.pid !== pid || now.status !== 'ready' || now.paused || !card) return
            const ramMibNow = await processTreeRamMib(pid)
            if (ramMibNow === null) return
            const figures = { vramMib: Math.max(0, card.memUsedMib - before), ramMib: ramMibNow, vramTotalMib: card.memTotalMib, ramTotalMib: ramMib().totalMib, at: Date.now() }
            log.info('profile.measured', profile.name, figures)
            await store.mutate((s) => ({ ...s, measured: { ...s.measured, [profile.id]: figures } }))
          })()
        }, 8000)
      }
      if (state.status !== 'starting') vramBefore = state.status === 'ready' ? vramBefore : null
    }

    const server = new ServerManager({
      getSettings: () => store.get(),
      // A model unloaded for another program reloads only with half the VRAM it usually takes free, and never asks
      // for more than is free at its start (Basalt applies it to the first load too, so a start is never refused).
      // Set whenever the profile was measured, so GPU handoff turned on later still finds it.
      guardMib: (profile) => {
        const m = store.get().measured[profile.id]
        const card = cardOf(profile.gpu)
        if (!m || !card) return null
        const guard = Math.min(Math.round(m.vramMib * 0.5), card.memTotalMib - card.memUsedMib - 1024)
        return guard >= 1024 ? guard : null
      },
      onState: (state) => {
        logState(state)
        measure(state)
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

    const minutesFile = join(dirname(location.path), 'basaltctl-power.json')
    const meter = new EnergyMeter({
      getSettings: () => store.get(),
      saveHours: async (hours) => {
        await store.mutate((s) => ({ ...s, energyHours: mergeHours(s.energyHours, hours) }))
      },
      // The power chart's two days by the minute, next to the settings file (too many entries to keep in it).
      loadMinutes: async () => {
        const saved = JSON.parse(await readFile(minutesFile, 'utf8')) as unknown
        return Array.isArray(saved) ? (saved as PowerMinute[]).filter((m) => typeof m?.t === 'number' && typeof m.gpuW === 'number') : []
      },
      saveMinutes: (minutes) => writeFile(minutesFile, JSON.stringify(minutes)),
      running: () => {
        const s = server.getState()
        if (s.status !== 'ready' && s.status !== 'starting' && s.status !== 'external') return null
        const profile = store.get().profiles.find((p) => p.id === s.profileId)
        return s.port === null ? null : { port: s.port, apiKey: s.apiKey, gpu: profile?.gpu ?? 0, source: `${s.status === 'external' ? 'external' : s.profileId}@${s.port}` }
      }
    })

    // CPU power from the sensor service, once the user installed it (Energy page).
    const cpuSensor = new CpuSensorClient((r) => meter.onCpuWatts(r.packageW === null ? null : r.packageW + (r.dramW ?? 0), r.t))
    const sensorsDir = app.isPackaged ? join(process.resourcesPath, 'sensors') : join(app.getAppPath(), 'resources', 'sensors')

    // Warns when a card goes clearly over the power limit set in basaltctl, or the limit was dropped.
    const power = new PowerWatch({
      targets: () => store.get().gpuPower.limits,
      enabled: () => store.get().gpuPower.watch,
      onChange: (alerts) => {
        for (const a of alerts) log.warn(`gpu-power.${a.kind}`, `${a.name}: ${a.kind === 'over' ? `${a.drawW} W` : `limit ${a.limitW} W`}, set ${a.targetW} W`)
        broadcast(EventChannels.powerAlerts, alerts)
      },
      notify
    })

    const gpu = new GpuSampler((samples) => {
      logGpu(samples)
      broadcast(Channels.gpuSample, samples)
      meter.onGpuSamples(samples)
      power.onSamples(samples)
    })

    const makeRoom = new MakeRoomWatcher({
      getSettings: () => store.get(),
      server,
      onChange: (m) => broadcast(EventChannels.makeRoomChanged, m),
      notify,
      processes: listProcesses,
      programVram: async () => {
        const total = gpu.latest[0]?.memTotalMib ?? null
        const procs = await gpuProcesses(total)
        return procs.length ? vramByProgram(procs) : null
      },
      free: () => {
        const s = server.getState()
        const profile = store.get().profiles.find((p) => p.id === s.profileId)
        const card = cardOf(profile?.gpu ?? 0)
        return { vramFreeMib: card ? card.memTotalMib - card.memUsedMib : null, ramFreeMib: ramMib().freeMib }
      }
    })

    const ipc = registerIpc({
      store, server, gpu, meter, cpuSensor, sensorsDir, makeRoom, power, view: () => view, portable: location.portable, warnings,
      log, diag, systemInfo, redact: () => ({ home: homedir(), secrets: secrets() })
    })
    diag.init()
    // After the first GPU reading, so the GPU is known.
    setTimeout(() => void systemInfo().then((info) => log.info('app.start', `basaltctl ${app.getVersion()} started`, info)), 3000)

    window = createMainWindow(devUrl, !startHidden)
    window.webContents.on('render-process-gone', (_event, details) => {
      log.error('app.renderer_gone', details.reason, { exitCode: details.exitCode })
    })
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame) log.error('app.renderer_load_failed', description, { code, url })
    })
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
    cpuSensor.start()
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
    // New versions of basaltctl and of Basalt, shortly after the start and every 6 hours (it often runs in the
    // tray for days); the title bar and the status bar mark them.
    const lookForUpdates = (): void => {
      if (!store.get().app.checkAppUpdates) return
      void checkAppUpdate(app.getVersion(), store.get().app.previewUpdates).then((u) => {
        if (u.newer) broadcast(EventChannels.appUpdate, u)
      })
      const dir = store.get().basaltDir
      if (dir) {
        void inspectBasalt(dir).then((b) => (b.version ? checkUpdates(b.version.replace(/^v/i, '')) : null)).then((u) => {
          if (u && !u.error) broadcast(EventChannels.basaltUpdate, u)
        }, () => {})
      }
    }
    setTimeout(lookForUpdates, 8000)
    setInterval(lookForUpdates, 6 * 3600_000)

    app.on('before-quit', (event) => {
      if (quitting) return
      quitting = true
      event.preventDefault()
      makeRoom.stop()
      gpu.stop()
      cpuSensor.stop()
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
