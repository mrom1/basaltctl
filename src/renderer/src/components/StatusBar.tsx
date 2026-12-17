import type { AppInfo } from '@shared/ipc'
import { useApp } from '../store'

export function StatusBar({ info, onUpdates }: { info: AppInfo; onUpdates: () => void }): React.JSX.Element {
  const appUpdate = useApp((s) => s.appUpdate)
  return (
    <footer className="statusbar">
      <span>settings {info.settingsPath}</span>
      <span className="right">
        basaltctl {info.version}
        {info.portable ? ' · portable' : ''}
        {appUpdate?.newer && appUpdate.latest ? (
          <button className="update-mark" onClick={onUpdates} title="Open Settings → Updates">{appUpdate.latest.version} available</button>
        ) : null}
      </span>
    </footer>
  )
}
