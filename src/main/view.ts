import { session, shell, WebContentsView, type BrowserWindow } from 'electron'
import type { ViewBounds } from '@shared/ipc'

const PARTITION = 'basalt-page'

/**
 * Basalt's own web page, shown inside the window over the Server page's content area. It runs in
 * its own session so the app's strict CSP does not apply to it, and so the API key header can be
 * added to its requests when the server needs one (an EventSource cannot set headers itself).
 */
export class BasaltPageView {
  private view: WebContentsView | null = null
  private url: string | null = null
  private bounds: ViewBounds = { visible: false, x: 0, y: 0, width: 0, height: 0 }
  private apiKey: string | null = null

  constructor(private readonly window: BrowserWindow) {
    session.fromPartition(PARTITION).webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders }
      if (this.apiKey && this.url && details.url.startsWith(this.url)) headers['Authorization'] = `Bearer ${this.apiKey}`
      callback({ requestHeaders: headers })
    })
  }

  /** Points the view at a running server (port), or at nothing. */
  setTarget(port: number | null, apiKey: string | null): void {
    const url = port === null ? null : `http://127.0.0.1:${port}/`
    this.apiKey = apiKey
    if (url === this.url) return
    this.url = url
    if (url) this.ensureView().webContents.loadURL(url).catch(() => {})
    this.apply()
  }

  setBounds(bounds: ViewBounds): void {
    this.bounds = bounds
    this.apply()
  }

  reload(): void {
    this.view?.webContents.reload()
  }

  private ensureView(): WebContentsView {
    if (this.view) return this.view
    const view = new WebContentsView({
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    })
    view.setBackgroundColor('#090B0D')
    // Links the page opens go to the default browser; the view itself stays on the server.
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    view.webContents.on('will-navigate', (event, url) => {
      if (this.url && url.startsWith(this.url)) return
      event.preventDefault()
      if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    })
    this.window.contentView.addChildView(view)
    this.view = view
    return view
  }

  private apply(): void {
    if (!this.view) return
    const show = this.bounds.visible && this.url !== null && this.bounds.width > 0 && this.bounds.height > 0
    this.view.setVisible(show)
    if (show) {
      this.view.setBounds({
        x: Math.round(this.bounds.x),
        y: Math.round(this.bounds.y),
        width: Math.round(this.bounds.width),
        height: Math.round(this.bounds.height)
      })
    }
  }
}
