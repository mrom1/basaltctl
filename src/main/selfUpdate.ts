import { access, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { GITHUB_REPO } from '@shared/branding'
import type { AppRelease, AppUpdateCheck } from '@shared/ipc'
import type { Report } from './fixes'
import { compareVersions } from './updates'
import { download, getJson, sha256Of } from './util/download'
import { run } from './util/exec'

// basaltctl updating itself from its own GitHub releases. The portable exe's launcher keeps the exe file
// locked while the app runs (checked: neither overwrite nor rename works), so a small helper swaps it
// after the app has quit, then starts the new one with the same arguments.

/**
 * The releases API; BASALTCTL_UPDATE_API or --update-api=<url> points tests at a local stand-in. The switch
 * survives a restart by the rename helper, which starts the exe without this app's environment.
 */
const apiBase = (): string =>
  process.argv.find((a) => a.startsWith('--update-api='))?.slice('--update-api='.length) ?? process.env['BASALTCTL_UPDATE_API'] ?? 'https://api.github.com'

interface GhRelease {
  tag_name: string
  body: string | null
  draft: boolean
  prerelease: boolean
  published_at: string
  html_url: string
  assets: { name: string; browser_download_url: string; size: number; digest?: string | null }[]
}

/**
 * Orders basaltctl versions: 0.2.0-preview.1 < 0.2.0-preview.2 < 0.2.0 < 0.2.1. A version with a suffix
 * is a preview of the one without, so testers on a preview are offered the final version.
 */
export function compareAppVersions(a: string, b: string): number {
  const split = (v: string): [number[], number[] | null] => {
    const [core = '', pre] = v.replace(/^v/i, '').split(/-(.*)/s)
    const nums = (s: string): number[] => s.split(/[.-]/).map((x) => Number.parseInt(x.replace(/\D+/g, ''), 10) || 0)
    return [nums(core), pre ? nums(pre) : null]
  }
  const cmp = (x: number[], y: number[]): number => {
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] ?? 0) - (y[i] ?? 0)
      if (d) return d < 0 ? -1 : 1
    }
    return 0
  }
  const [ca, pa] = split(a)
  const [cb, pb] = split(b)
  return cmp(ca, cb) || (pa && pb ? cmp(pa, pb) : pa ? -1 : pb ? 1 : 0)
}

export function toAppReleases(json: GhRelease[], includePreviews = false): AppRelease[] {
  return json
    .filter((r) => !r.draft && (includePreviews || !r.prerelease))
    .map((r) => {
      const version = r.tag_name.replace(/^v/i, '')
      const asset = r.assets.find((a) => /^basaltctl-.+-portable\.exe$/i.test(a.name))
      const digest = asset?.digest?.startsWith('sha256:') ? asset.digest.slice(7) : null
      return {
        version, publishedAt: r.published_at, notes: r.body ?? '', url: r.html_url,
        assetUrl: asset?.browser_download_url ?? null, assetSize: asset?.size ?? null, sha256: digest
      }
    })
    .filter((r) => r.assetUrl)
    .sort((a, b) => compareAppVersions(b.version, a.version))
}

/** The exe the user started: the portable launcher, not the copy it unpacked to %TEMP%. Null when not portable. */
export function portableExe(): string | null {
  return process.env['PORTABLE_EXECUTABLE_FILE'] ?? null
}

export async function checkAppUpdate(current: string, includePreviews = false): Promise<AppUpdateCheck> {
  const canUpdate = portableExe() !== null
  try {
    const releases = toAppReleases(await getJson<GhRelease[]>(`${apiBase()}/repos/${GITHUB_REPO}/releases?per_page=20`), includePreviews)
    const latest = releases[0] ?? null
    const newer = !!latest && compareAppVersions(latest.version, current) > 0
    const ready = newer && latest ? await downloadedUpdate(latest) : false
    return { current, latest, newer, canUpdate, downloaded: ready, error: null }
  } catch (error) {
    const message = (error as Error).message
    const hint = /HTTP 404/.test(message) ? `No published releases found on github.com/${GITHUB_REPO} (the repository may still be private).` : `Could not reach GitHub: ${message}`
    return { current, latest: null, newer: false, canUpdate, downloaded: false, error: hint }
  }
}

const pendingPath = (exe: string): string => `${exe}.new`

/** True when the release's exe is already downloaded next to the running one and checks out. */
async function downloadedUpdate(release: AppRelease): Promise<boolean> {
  const exe = portableExe()
  if (!exe) return false
  try {
    const s = await stat(pendingPath(exe))
    if (release.assetSize && s.size !== release.assetSize) return false
    return release.sha256 ? (await sha256Of(pendingPath(exe))) === release.sha256 : true
  } catch {
    return false
  }
}

/** Downloads the new exe next to the running one (same drive, so the swap is a rename) and verifies it. */
export async function downloadAppUpdate(release: AppRelease, report: Report): Promise<void> {
  const exe = portableExe()
  if (!exe) throw new Error('Only the portable exe can update itself. Download the new version from GitHub.')
  if (!release.assetUrl) throw new Error(`Release ${release.version} has no portable exe.`)
  const target = pendingPath(exe)
  await download(release.assetUrl, target, (got, total) =>
    report(`Downloading basaltctl ${release.version}: ${(got / 1048576).toFixed(0)} of ${((total ?? release.assetSize ?? 0) / 1048576).toFixed(0)} MB`, total ? (got / total) * 0.95 : null)
  )
  report('Checking the download', 0.97)
  try {
    if (release.assetSize && (await stat(target)).size !== release.assetSize) throw new Error('its size does not match the release')
    if (release.sha256 && (await sha256Of(target)) !== release.sha256) throw new Error('its checksum does not match the release')
    // A Windows program starts with "MZ"; an HTML error page saved by mistake does not.
    const fh = await open(target, 'r')
    const head = Buffer.alloc(2)
    await fh.read(head, 0, 2, 0)
    await fh.close()
    if (head.toString('latin1') !== 'MZ') throw new Error('it is not a Windows program')
  } catch (error) {
    await rm(target, { force: true })
    throw new Error(`The downloaded update was deleted: ${(error as Error).message}.`)
  }
  // The swap needs the version for the new file name (updatedExePath).
  await writeFile(`${target}.json`, JSON.stringify({ version: release.version }), 'utf8')
  report(`basaltctl ${release.version} is ready; restart to use it`, 1)
}

const RELEASE_NAME = /^basaltctl-\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-portable\.exe$/i

/**
 * Where the updated exe goes. An exe still named like a release download (basaltctl-0.1.0-portable.exe) takes
 * the new release's name, so the name does not claim the old version; any other name (basaltctl.exe, one the
 * user chose) stays.
 */
export function updatedExePath(exe: string, version: string): string {
  return RELEASE_NAME.test(basename(exe)) ? join(dirname(exe), `basaltctl-${version}-portable.exe`) : exe
}

/**
 * The helper's script: wait for the launcher to exit, swap the exe (restoring the old one on failure), start
 * it. $Target is where the new exe goes: the same path, or the new release name beside it (kept when that
 * name is taken by another file).
 */
export const SWAP_SCRIPT = `param([int]$LauncherPid, [string]$Exe, [string]$Target, [string]$ArgsFile)
$ErrorActionPreference = 'Stop'
$new = "$Exe.new"; $old = "$Exe.old"
if (-not $Target -or ($Target -ne $Exe -and (Test-Path -LiteralPath $Target))) { $Target = $Exe }
try { Wait-Process -Id $LauncherPid -Timeout 120 -ErrorAction SilentlyContinue } catch {}
$moved = $false
for ($i = 0; $i -lt 60 -and -not $moved; $i++) {
  try { if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }; Move-Item -LiteralPath $Exe -Destination $old; $moved = $true } catch { Start-Sleep -Milliseconds 500 }
}
$run = $Exe
if ($moved) {
  try { Move-Item -LiteralPath $new -Destination $Target; $run = $Target } catch { Move-Item -LiteralPath $old -Destination $Exe }
}
$argList = @(Get-Content -LiteralPath $ArgsFile -Encoding UTF8 | Where-Object { $_ -ne '' })
if ($run -ne $Exe) { $from = "--updated-from=$Exe"; if ($from -match '\\s') { $from = '"' + $from + '"' }; $argList += $from }
Remove-Item -LiteralPath "$new.json" -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $ArgsFile -Force -ErrorAction SilentlyContinue
if ($argList.Count) { Start-Process -FilePath $run -ArgumentList $argList } else { Start-Process -FilePath $run }
Start-Sleep -Seconds 10
Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`

/**
 * Starts the detached helper that swaps in the downloaded exe once this app (and its launcher) have
 * exited, then relaunches with args. The caller quits the app right after.
 */
export async function scheduleSwap(args: string[]): Promise<void> {
  const exe = portableExe()
  if (!exe) throw new Error('Only the portable exe can update itself.')
  await access(pendingPath(exe))
  const version = await readFile(`${pendingPath(exe)}.json`, 'utf8').then((t) => (JSON.parse(t) as { version?: string }).version ?? null, () => null)
  const target = version ? updatedExePath(exe, version) : exe
  await startHelper('update', SWAP_SCRIPT, exe, target, args)
}

/**
 * The helper's script for a rename alone: an exe updated by an older version (which swapped the file but kept
 * its name) takes its own version's name. On success the renamed exe starts with --updated-from=<old path>;
 * when it cannot be renamed, the old one starts again with --rename-failed, so it does not try at every start.
 */
export const RENAME_SCRIPT = `param([int]$LauncherPid, [string]$Exe, [string]$Target, [string]$ArgsFile)
$ErrorActionPreference = 'Stop'
try { Wait-Process -Id $LauncherPid -Timeout 120 -ErrorAction SilentlyContinue } catch {}
$renamed = $false
if (-not (Test-Path -LiteralPath $Target)) {
  for ($i = 0; $i -lt 60 -and -not $renamed; $i++) {
    try { Move-Item -LiteralPath $Exe -Destination $Target; $renamed = $true } catch { Start-Sleep -Milliseconds 500 }
  }
}
$argList = @(Get-Content -LiteralPath $ArgsFile -Encoding UTF8 | Where-Object { $_ -ne '' })
Remove-Item -LiteralPath $ArgsFile -Force -ErrorAction SilentlyContinue
if ($renamed) { $run = $Target; $flag = "--updated-from=$Exe" } else { $run = $Exe; $flag = '--rename-failed' }
if ($flag -match '\\s') { $flag = '"' + $flag + '"' }
$argList += $flag
Start-Process -FilePath $run -ArgumentList $argList
Start-Sleep -Seconds 5
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`

/**
 * The name this exe should have, when it is named like a release download of another version (an older
 * basaltctl updated it and kept the old name); null when the name is right or chosen by the user.
 */
export function rightName(exe: string, version: string): string | null {
  const target = updatedExePath(exe, version)
  return target.toLowerCase() === exe.toLowerCase() ? null : target
}

/** Starts the helper that renames the exe once this app (and its launcher) have exited. The caller quits right after. */
export async function scheduleRename(target: string, args: string[]): Promise<void> {
  const exe = portableExe()
  if (!exe) throw new Error('Only the portable exe can rename itself.')
  await startHelper('rename', RENAME_SCRIPT, exe, target, args)
}

/** Escapes a value for a PowerShell double-quoted string: the backtick is the escape, so ` $ " all double. */
export const psQuote = (s: string): string => s.replace(/[`$"]/g, (c) => `\`${c}`)

/** Writes a helper script and its arguments to %TEMP% and starts it outside this app's job (see below). */
async function startHelper(kind: string, scriptText: string, exe: string, target: string, args: string[]): Promise<void> {
  const stamp = Date.now()
  const script = join(tmpdir(), `basaltctl-${kind}-${stamp}.ps1`)
  const argsFile = join(tmpdir(), `basaltctl-${kind}-${stamp}.args`)
  await writeFile(script, scriptText, 'utf8')
  // One argument per line, quoted when needed, so paths with spaces survive.
  await writeFile(argsFile, args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join('\r\n'), 'utf8')
  // The portable exe's launcher is this process's parent; it exits after the app and holds the file until then.
  const helper =
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${psQuote(script)}"` +
    ` -LauncherPid ${process.ppid} -Exe "${psQuote(exe)}" -Target "${psQuote(target)}" -ArgsFile "${psQuote(argsFile)}"`
  // The launcher runs the app in a job object that ends every child process when it exits: a helper spawned
  // from here was killed exactly when it should have started swapping. Created through WMI, the helper is
  // a child of the WMI service instead, outside that job. The command line travels in an environment
  // variable, so no quoting can break it.
  const create =
    "$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 };" +
    "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:BASALTCTL_HELPER; ProcessStartupInformation = $si };" +
    'Write-Output $r.ReturnValue'
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', create], { timeoutMs: 30_000, env: { ...process.env, BASALTCTL_HELPER: helper } })
  if (r.stdout.trim() !== '0') throw new Error(`Could not start the ${kind} helper (WMI returned ${r.stdout.trim() || r.stderr.trim() || r.code}).`)
}

/**
 * Removes what an earlier update left: the replaced exe (the helper usually deletes it). After an update that
 * renamed the exe, `previousExe` is the old path, whose leftover goes too.
 */
export async function cleanupAfterUpdate(previousExe: string | null): Promise<void> {
  const exe = portableExe()
  for (const path of new Set([exe, previousExe].filter((p): p is string => !!p))) await rm(`${path}.old`, { force: true }).catch(() => {})
}

/** The old exe path when this start follows an update that renamed the exe (--updated-from). */
export function updatedFrom(argv: string[]): string | null {
  const from = argv.find((a) => a.startsWith('--updated-from='))?.slice('--updated-from='.length).replace(/^"|"$/g, '')
  return from || null
}

/** The arguments to restart with: the user's own (settings, user data, offscreen), plus a profile to resume. */
export function relaunchArgs(argv: string[], resumeProfileId: string | null): string[] {
  const keep = argv.slice(1).filter((a) => a.startsWith('--') && !a.startsWith('--resume-profile=') && !a.startsWith('--type=') && !a.startsWith('--updated-from=') && a !== '--rename-failed')
  return resumeProfileId ? [...keep, `--resume-profile=${resumeProfileId}`] : keep
}

export function exeName(): string {
  return basename(portableExe() ?? process.execPath)
}

export function exeDir(): string {
  return dirname(portableExe() ?? process.execPath)
}
