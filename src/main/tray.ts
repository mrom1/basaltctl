import { join } from 'node:path'
import { app, Menu, nativeImage, Tray, type BrowserWindow } from 'electron'
import type { ServerState } from '@shared/ipc'
import { PRODUCT_NAME } from '@shared/branding'

const LABEL: Record<ServerState['status'], string> = {
  stopped: 'stopped', starting: 'starting', ready: 'running', stopping: 'stopping', failed: 'failed', external: 'running (outside BasaltDeck)'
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

  constructor(private readonly actions: TrayActions) {
    const icon = nativeImage.createFromPath(join(app.getAppPath(), 'resources', 'icon.png')).resize({ width: 16, height: 16 })
    this.tray = new Tray(icon)
    this.tray.on('click', () => actions.show())
    this.update({ status: 'stopped' } as ServerState)
  }

  update(state: ServerState): void {
    const running = state.status === 'ready' || state.status === 'starting'
    const profile = this.actions.activeProfileName()
    this.tray.setToolTip(`${PRODUCT_NAME} · Basalt ${LABEL[state.status]}${state.profileName ? ` · ${state.profileName}` : ''}`)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Basalt ${LABEL[state.status]}`, enabled: false },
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
