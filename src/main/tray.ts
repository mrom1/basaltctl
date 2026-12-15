import { join } from 'node:path'
import { app, Menu, nativeImage, Tray, type BrowserWindow } from 'electron'
import type { ServerState } from '@shared/ipc'
import { PRODUCT_NAME } from '@shared/branding'

const LABEL: Record<ServerState['status'], string> = {
  stopped: 'stopped', starting: 'starting', ready: 'running', stopping: 'stopping', failed: 'failed', external: 'running (outside basaltctl)'
}

/** Basalt's app mark as a multi-size Windows icon, inside the app package. */
export function appIconPath(): string {
  return join(app.getAppPath(), 'resources', 'icon.ico')
}

export interface TrayActions {
  show(): void
  start(): void
  stop(): void
  quit(): void
  activeProfileName(): string | null
}

/** The notification-area icon: status at a glance, start/stop, and the way back to the window. */
export class AppTray {
  private tray: Tray
  private menuKey = ''

  constructor(private readonly actions: TrayActions) {
    // The .ico holds 16-256 px; Windows picks the tray's size itself, sharper than a resized PNG.
    this.tray = new Tray(nativeImage.createFromPath(appIconPath()))
    this.tray.on('click', () => actions.show())
    this.update({ status: 'stopped' } as ServerState)
  }

  update(state: ServerState): void {
    const running = state.status === 'ready' || state.status === 'starting'
    const profile = this.actions.activeProfileName()
    const label = state.paused && state.status === 'ready' ? 'paused' : LABEL[state.status]
    this.tray.setToolTip(`${PRODUCT_NAME} · Basalt ${label}${state.profileName ? ` · ${state.profileName}` : ''}`)
    // The state changes every second while a model loads. Replacing the menu while it is open leaves the
    // open one dead (it stops reacting, or ends up behind the taskbar), so it is only replaced when what
    // it shows changes.
    const key = JSON.stringify([label, running, profile])
    if (key === this.menuKey) return
    this.menuKey = key
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Basalt ${label}`, enabled: false },
        { type: 'separator' },
        { label: `Open ${PRODUCT_NAME}`, click: () => this.actions.show() },
        running
          ? { label: 'Stop Basalt', click: () => this.actions.stop() }
          : { label: profile ? `Start "${profile}"` : 'Start Basalt', enabled: profile !== null && state.status !== 'stopping' && state.status !== 'external', click: () => this.actions.start() },
        { type: 'separator' },
        { label: 'Quit', click: () => this.actions.quit() }
      ])
    )
  }

  destroy(): void {
    this.tray.destroy()
  }
}

export function attachCloseToTray(window: BrowserWindow, enabled: () => boolean, quitting: () => boolean): void {
  window.on('close', (event) => {
    if (!quitting() && enabled()) {
      event.preventDefault()
      window.hide()
    }
  })
}
