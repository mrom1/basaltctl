import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { AppInfo } from '@shared/ipc'
import { useApp } from '../store'

interface BoundaryState { failed: boolean }

/** An update notification must never take down the rest of the window if its view fails to render. */
class UpdateMarkBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { failed: false }

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true }
  }

  componentDidCatch(error: Error, _info: ErrorInfo): void {
    console.error('Could not render the basaltctl update notification:', error)
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

export function StatusBar({ info, onUpdates }: { info: AppInfo; onUpdates: () => void }): React.JSX.Element {
  return (
    <footer className="statusbar">
      <span>settings {info.settingsPath}</span>
      <span className="right">
        basaltctl {info.version}
        {info.portable ? ' · portable' : ''}
        <UpdateMarkBoundary><UpdateMark onUpdates={onUpdates} /></UpdateMarkBoundary>
      </span>
    </footer>
  )
}

function UpdateMark({ onUpdates }: { onUpdates: () => void }): React.JSX.Element | null {
  const appUpdate = useApp((s) => s.appUpdate)
  if (!appUpdate?.newer || !appUpdate.latest) return null
  return <button className="update-mark" onClick={onUpdates} title="Open Settings → Updates">{appUpdate.latest.version} available</button>
}
