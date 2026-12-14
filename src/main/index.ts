import { app, BrowserWindow } from 'electron'
import { APP_ID } from '@shared/branding'
import { registerIpc } from './ipc'
import { resolveSettingsPath } from './paths'
import { SettingsStore } from './settingsStore'
import { createMainWindow } from './window'

const devUrl = process.env['ELECTRON_RENDERER_URL']

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  app.whenReady().then(async () => {
    app.setAppUserModelId(APP_ID)

    const location = resolveSettingsPath({
      argv: process.argv,
      env: process.env,
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      cwd: process.cwd()
    })
    const store = new SettingsStore(location.path)
    const warnings = await store.load()

    registerIpc(store, location.portable, warnings)
    createMainWindow(devUrl)
  })

  app.on('window-all-closed', () => app.quit())
}
