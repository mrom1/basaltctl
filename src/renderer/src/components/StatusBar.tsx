import type { AppInfo } from '@shared/ipc'

export function StatusBar({ info }: { info: AppInfo }): React.JSX.Element {
  return (
    <footer className="statusbar">
      <span>settings {info.settingsPath}</span>
      <span className="right">
        basaltctl {info.version}
        {info.portable ? ' · portable' : ''}
      </span>
    </footer>
  )
}
