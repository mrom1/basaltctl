// The product name lives here and in package.json / electron-builder.yml only.
export const PRODUCT_NAME = 'basaltctl'
export const APP_ID = 'dev.basaltctl.app'
/**
 * The app id of development and test runs (electron.exe from the repo). Kept apart from APP_ID: to show a
 * notification, Electron writes a Start menu shortcut for the running app id pointing at electron.exe, and
 * Windows then uses that shortcut's icon for every window with the id, the installed app's too.
 */
export const DEV_APP_ID = `${APP_ID}.dev`
export const SETTINGS_FILE_NAME = 'basaltctl.json'
/** Where basaltctl's own releases are published (self-update). */
export const GITHUB_REPO = 'mrom1/basaltctl'

/** The feature that stops Basalt or switches to a lighter profile while listed programs run. */
export const HANDOFF = 'GPU handoff'
