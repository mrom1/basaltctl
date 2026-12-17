import { access, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PreviousInstall, ReleaseInfo, UpdateCheck, UpdateResult } from '@shared/ipc'
import type { Report } from './fixes'
import { installVenv } from './fixes'
import { LEGACY_BASALT_ITEMS } from './legacy'
import { readRequirements } from './requirements'
import { downloadVerified, extractZip, getJson } from './util/download'

const REPO = 'jesdga95/basalt'
const WORK = '.basaltctl-update'
const PREVIOUS = '.basaltctl-previous'
const MANIFEST = 'basaltctl-previous.json'

/**
 * Never moved by an update or a rollback, whatever a release contains. Besides basaltctl's own folders: the
 * user's data, which a release ever shipping a folder of the same name would otherwise carry off into the
 * previous-install folder, and the update after that would delete: models (where downloads go by default),
 * the portable Python, and the user's own Basalt configs with their token totals.
 */
const PROTECTED = new Set(['.venv', 'basaltctl', WORK, PREVIOUS, '.git', 'models', 'python', ...LEGACY_BASALT_ITEMS].map((n) => n.toLowerCase()))
export const isProtected = (name: string): boolean => PROTECTED.has(name.toLowerCase()) || /^basalt_config.*\.json$/i.test(name)

interface GhRelease {
  tag_name: string
  name: string | null
  body: string | null
  draft: boolean
  prerelease: boolean
  published_at: string
  html_url: string
  assets: { name: string; browser_download_url: string; size: number; digest?: string | null }[]
}

interface Manifest {
  version: string
  /** Top-level names the saved install consists of. */
  items: string[]
}

/** Compares "v0.7.3" style versions numerically; -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.replace(/^v/i, '').split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}

export function windowsAssetName(version: string, arch: string = process.arch): string {
  return `basalt-v${version.replace(/^v/i, '')}-windows-${arch === 'arm64' ? 'arm64' : 'x64'}.zip`
}

export function toReleases(json: GhRelease[], arch: string = process.arch): ReleaseInfo[] {
  return json
    .filter((r) => !r.draft && !r.prerelease)
    .map((r) => {
      const version = r.tag_name.replace(/^v/i, '')
      const asset = r.assets.find((a) => a.name === windowsAssetName(version, arch))
      return {
        version, tag: r.tag_name, publishedAt: r.published_at, notes: r.body ?? '', url: r.html_url,
        assetUrl: asset?.browser_download_url ?? null, assetSize: asset?.size ?? null,
        sha256: asset?.digest?.startsWith('sha256:') ? asset.digest.slice(7) : null
      }
    })
    .sort((x, y) => compareVersions(y.version, x.version))
}

export async function checkUpdates(installed: string | null): Promise<UpdateCheck> {
  try {
    const releases = toReleases(await getJson<GhRelease[]>(`https://api.github.com/repos/${REPO}/releases?per_page=15`))
    const latest = releases[0] ?? null
    const newer = installed ? releases.filter((r) => compareVersions(r.version, installed) > 0) : []
    return { installed, latest, newer, releases, error: null }
  } catch (error) {
    return { installed, latest: null, newer: [], releases: [], error: `Could not reach GitHub: ${(error as Error).message}` }
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** What a Windows release archive holds at its top level (Basalt 0.7.x). */
const RELEASE_ITEMS = ['bin', 'serve', 'tools', 'data', 'docs', 'requirements.txt', 'pyproject.toml', 'uv.lock', 'README.md', 'LICENSE', 'THIRD_PARTY_LICENSES']

/** The items of the installed release: the known release items and anything the incoming one also has. */
async function currentReleaseItems(basaltDir: string, incoming: string[]): Promise<string[]> {
  const wanted = new Set([...RELEASE_ITEMS, ...incoming])
  return (await readdir(basaltDir)).filter((n) => wanted.has(n))
}

async function readManifest(dir: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await readFile(join(dir, MANIFEST), 'utf8')) as Manifest
  } catch {
    return null
  }
}

export async function previousInstall(basaltDir: string): Promise<PreviousInstall | null> {
  const dir = join(basaltDir, PREVIOUS)
  const m = await readManifest(dir)
  return m ? { version: m.version, dir } : null
}

/**
 * Moves `incoming` (top-level names in sourceDir) into basaltDir. What they replace, plus the
 * items of the install being left (`outgoing`), moves into a fresh previous-install folder with a
 * manifest, which then replaces the old one. All renames stay on one volume. If a move fails, the
 * moves done so far are undone and the error is rethrown.
 */
export async function swapInstall(
  basaltDir: string,
  sourceDir: string,
  incoming: string[],
  outgoing: string[],
  outgoingVersion: string
): Promise<void> {
  const names = (list: string[]): string[] => list.filter((n) => !isProtected(n) && n !== MANIFEST)
  const inNames = names(incoming)
  const outNames = [...new Set(names([...outgoing, ...inNames]))]
  const nextPrev = join(basaltDir, `${PREVIOUS}.next`)
  await rm(nextPrev, { recursive: true, force: true })
  await mkdir(nextPrev, { recursive: true })

  const movedOut: string[] = []
  const movedIn: string[] = []
  try {
    for (const n of outNames) {
      if (!(await exists(join(basaltDir, n)))) continue
      await rename(join(basaltDir, n), join(nextPrev, n))
      movedOut.push(n)
    }
    for (const n of inNames) {
      await rename(join(sourceDir, n), join(basaltDir, n))
      movedIn.push(n)
    }
  } catch (error) {
    for (const n of movedIn.reverse()) await rename(join(basaltDir, n), join(sourceDir, n)).catch(() => {})
    for (const n of movedOut.reverse()) await rename(join(nextPrev, n), join(basaltDir, n)).catch(() => {})
    await rm(nextPrev, { recursive: true, force: true })
    throw new Error(`The swap failed and was undone: ${(error as Error).message}. Is Basalt or a file in its folder still open?`)
  }

  await writeFile(join(nextPrev, MANIFEST), JSON.stringify({ version: outgoingVersion, items: movedOut } satisfies Manifest, null, 2), 'utf8')
  const prev = join(basaltDir, PREVIOUS)
  await rm(prev, { recursive: true, force: true })
  await rename(nextPrev, prev)
}

/**
 * DLLs basaltctl (or the user) put into bin that no release ships: cuBLAS from the setup and FFmpeg for
 * video. A swap replaces the whole bin folder, so they are copied from the bin that left into the one that
 * came in, unless the new one has its own. Only these names; an old release's own DLLs are never carried.
 */
const ADDED_DLL = /^(cublas|cublasLt|cudart|nvblas)64_\d+\.dll$|^(avcodec|avformat|avutil|avfilter|avdevice|swscale|swresample|postproc)-\d+\.dll$/i

export async function carryOverAddedDlls(fromBin: string, toBin: string): Promise<string[]> {
  const have = new Set((await readdir(toBin).catch(() => [] as string[])).map((n) => n.toLowerCase()))
  const carried: string[] = []
  for (const name of await readdir(fromBin).catch(() => [] as string[])) {
    if (!ADDED_DLL.test(name) || have.has(name.toLowerCase())) continue
    await copyFile(join(fromBin, name), join(toBin, name))
    carried.push(name)
  }
  return carried
}

export interface InstallOutcome extends UpdateResult {
  requirementsChanged: boolean
  packFormatChanged: boolean
}

/** Basalt's package pins in a folder, comparable across the requirements.txt (0.7) and pyproject.toml (0.8) layouts. */
async function packageSpecs(dir: string): Promise<string> {
  return JSON.stringify((await readRequirements(dir))?.specs ?? [])
}

/**
 * Brings the venv to the new release's packages. The release is already in place by then, so a pip failure
 * does not fail the update: it comes back as the error to show beside the installed version.
 */
async function updatePackages(basaltDir: string, report: Report): Promise<string | null> {
  try {
    await installVenv(basaltDir, (m) => report(m, null))
    return null
  } catch (error) {
    return (error as Error).message
  }
}

/** Downloads a release, swaps it in, keeps the old one for rollback, and updates the venv if needed. */
export async function installRelease(basaltDir: string, release: ReleaseInfo, installed: string, report: Report): Promise<InstallOutcome> {
  if (!release.assetUrl) throw new Error(`Release ${release.version} has no ${windowsAssetName(release.version)}.`)
  const work = join(basaltDir, WORK)
  await rm(work, { recursive: true, force: true })
  try {
    const zip = join(work, windowsAssetName(release.version))
    await downloadVerified(release.assetUrl, zip, release.sha256, `Basalt ${release.version}`, report, 0, 0.8)
    report('Extracting', 0.82)
    const staging = join(work, 'staging')
    await extractZip(zip, staging)

    // The archive holds one folder (basalt-vX.Y.Z-windows-x64/) with bin, serve, tools, data, docs.
    let root = staging
    const top = await readdir(staging)
    if (top.length === 1 && top[0] && (await exists(join(staging, top[0], 'bin')))) root = join(staging, top[0])
    if (!(await exists(join(root, 'bin', 'basalt.exe')))) throw new Error('The archive has no bin\\basalt.exe; not installing it.')

    const read = (p: string): Promise<string> => readFile(p, 'utf8').catch(() => '')
    const [oldReq, newReq, oldFmt, newFmt] = await Promise.all([
      packageSpecs(basaltDir), packageSpecs(root),
      read(join(basaltDir, 'docs', 'basalt-file-changelog.md')), read(join(root, 'docs', 'basalt-file-changelog.md'))
    ])

    report('Swapping in the new release', 0.88)
    const incoming = await readdir(root)
    await swapInstall(basaltDir, root, incoming, await currentReleaseItems(basaltDir, incoming), installed)
    await carryOverAddedDlls(join(basaltDir, PREVIOUS, 'bin'), join(basaltDir, 'bin'))

    const requirementsChanged = oldReq !== newReq
    const packagesError = requirementsChanged ? await updatePackages(basaltDir, report) : null
    report(`Basalt ${release.version} installed`, 1)
    return { version: release.version, packagesError, requirementsChanged, packFormatChanged: oldFmt.trim() !== newFmt.trim() }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** Swaps the saved previous install back in; the one it replaces becomes the new "previous". */
export async function rollback(basaltDir: string, installed: string, report: Report): Promise<UpdateResult> {
  const prevDir = join(basaltDir, PREVIOUS)
  const manifest = await readManifest(prevDir)
  if (!manifest) throw new Error('There is no previous Basalt version to go back to.')
  const oldReq = await packageSpecs(basaltDir)

  // Stage the saved install outside PREVIOUS, since the swap rebuilds that folder.
  const staged = join(basaltDir, WORK, 'rollback')
  await rm(join(basaltDir, WORK), { recursive: true, force: true })
  await mkdir(join(basaltDir, WORK), { recursive: true })
  await rename(prevDir, staged)
  try {
    report(`Going back to Basalt ${manifest.version}`, 0.3)
    await swapInstall(basaltDir, staged, manifest.items, await currentReleaseItems(basaltDir, manifest.items), installed)
    await carryOverAddedDlls(join(basaltDir, PREVIOUS, 'bin'), join(basaltDir, 'bin'))
  } catch (error) {
    await rename(staged, prevDir).catch(() => {})
    throw error
  } finally {
    await rm(join(basaltDir, WORK), { recursive: true, force: true })
  }
  const requirementsChanged = oldReq !== (await packageSpecs(basaltDir))
  const packagesError = requirementsChanged ? await updatePackages(basaltDir, report) : null
  report(`Back on Basalt ${manifest.version}`, 1)
  return { version: manifest.version, packagesError }
}
