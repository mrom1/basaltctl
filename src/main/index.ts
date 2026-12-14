import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, Notification } from 'electron'
import { APP_ID } from '@shared/branding'
import { Channels, EventChannels } from '@shared/ipc'
import { EnergyMeter, mergeHours } from './energy'
import { migrateBasaltFolder, migrateSettingsFile } from './legacy'
import { MakeRoomWatcher } from './makeRoom'
import { GpuSampler } from './gpu'
import { registerIpc } from './ipc'
import { resolveSettingsPath } from './paths'
import { checkAppUpdate, cleanupAfterUpdate } from './selfUpdate'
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

  const notify = (title: string, body: string): void => {
    if (Notification.isSupported()) new Notification({ title, body }).show()
  }

  app.whenReady().then(async () => {
    app.setAppUserModelId(APP_ID)

    const location = resolveSettingsPath({
      argv: process.argv, env: process.env, isPackaged: app.isPackaged, execPath: process.execPath, cwd: process.cwd(),
      appData: app.getPath('appData'), fileExists: existsSync
    })
    const store = new SettingsStore(location.path, (s) => broadcast(EventChannels.settingsChanged, s))
    // Carry over what the app left on disk while it was called BasaltDeck; a failure is a warning, not a stop.
    const migrationWarnings: string[] = []
    await migrateSettingsFile(location.path).catch((e: Error) => migrationWarnings.push(`Could not carry over the old settings file: ${e.message}`))
    const warnings = [...migrationWarnings, ...(await store.load())]
    const basaltDir = store.get().basaltDir
    if (basaltDir) await migrateBasaltFolder(basaltDir).catch((e: Error) => warnings.push(`Could not rename the old basaltdeck folder in ${basaltDir}: ${e.message}`))

    let view: BasaltPageView | null = null
    let tray: AppTray | null = null

    const server = new ServerManager({
      getSettings: () => store.get(),
      onState: (state) => {
        broadcast(Channels.serverState, state)
        const ready = state.status === 'ready' || state.status === 'external'
        view?.setTarget(ready ? state.port : null, state.apiKey)
        tray?.update(state)
      },
      onLog: (lines) => broadcast(Channels.serverLog, lines),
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
        return s.port === null ? null : { port: s.port, apiKey: s.apiKey, gpu: profile?.gpu ?? 0 }
      }
    })

    const gpu = new GpuSampler((samples) => {
      broadcast(Channels.gpuSample, samples)
      meter.onGpuSamples(samples)
    })

    const makeRoom = new MakeRoomWatcher(() => store.get(), server, (m) => broadcast(EventChannels.makeRoomChanged, m), notify)

    const ipc = registerIpc({ store, server, gpu, meter, makeRoom, view: () => view, portable: location.portable, warnings })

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

    void cleanupAfterUpdate()
    if (s.app.checkAppUpdates) {
      setTimeout(() => {
        void checkAppUpdate(app.getVersion()).then((u) => {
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
      const done = Promise.all([meter.dispose(), server.dispose(), ipc.pauseDownload()])
      void Promise.race([done, new Promise((r) => setTimeout(r, 12_000))]).finally(() => {
        tray?.destroy()
        app.quit()
      })
    })
  })

  app.on('window-all-closed', () => app.quit())
}
