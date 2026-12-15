import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, shell } from 'electron'
import { DEV_APP_ID, PRODUCT_NAME } from '@shared/branding'
import { appIconPath } from './tray'

const here = fileURLToPath(new URL('.', import.meta.url))

// Basalt's web UI ground (--basalt-950) and dimmest text, so the native caption buttons
// sit on the same black as the page.
const GROUND = '#090B0D'
const CAPTION_SYMBOLS = '#7E8993'
export const TITLE_BAR_HEIGHT = 48

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'"

export function createMainWindow(devUrl: string | undefined, show = true): BrowserWindow {
  // End-to-end tests: a real, painting window placed outside every monitor, without focus or a taskbar
  // button, so nobody sees it (a hidden window stops painting, and screenshots of it hang).
  const offscreen = process.argv.includes('--offscreen')
  const window = new BrowserWindow({
    ...(offscreen ? { x: -20000, y: 0, skipTaskbar: true, focusable: false } : {}),
    title: PRODUCT_NAME,
    // The packaged exe carries the icon too; this also covers dev runs and the taskbar.
    icon: appIconPath(),
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    backgroundColor: GROUND,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: GROUND, symbolColor: CAPTION_SYMBOLS, height: TITLE_BAR_HEIGHT },
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  // With the app's own app id (index.ts), Windows takes the taskbar button's icon from the program file, which in
  // a dev run is electron.exe, not from the window icon. Naming the icon for the taskbar fixes that; the
  // packaged exe carries Basalt's icon itself.
  if (process.platform === 'win32' && !app.isPackaged) {
    window.setAppDetails({ appId: DEV_APP_ID, appIconPath: appIconPath(), appIconIndex: 0, relaunchDisplayName: PRODUCT_NAME })
  }

  // Started with Windows (--hidden): stay in the tray until opened.
  if (offscreen) window.once('ready-to-show', () => window.showInactive())
  else if (show) window.once('ready-to-show', () => window.show())

  // The dev server injects inline scripts for hot reload, so the policy is for packaged builds.
  if (!devUrl) {
    window.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CSP] } })
    })
  }

  // Links open in the default browser; the app's own page never navigates away.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(here, '../renderer/index.html'))

  return window
}
