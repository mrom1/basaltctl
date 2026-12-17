// Builds the CPU power sensor into resources/sensors: compiles basaltctl-sensors.cs with the C# compiler that ships with
// Windows (.NET Framework 4), and fetches PawnIO's installer and the two modules it loads, at pinned versions checked
// by SHA-256. electron-builder copies the folder next to the app (extraResources).
//
//   node sensors/build.mjs
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'resources', 'sensors')

// PawnIO 2.2.0 (https://github.com/namazso/PawnIO.Setup) and its modules 0.2.12 (https://github.com/namazso/PawnIO.Modules).
const SETUP = {
  url: 'https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe',
  sha256: '1f519a22e47187f70a1379a48ca604981c4fcf694f4e65b734aaa74a9fba3032'
}
const MODULES = {
  url: 'https://github.com/namazso/PawnIO.Modules/releases/download/0.2.12/release_0_2_12.zip',
  sha256: '09698897ce19b92f1043a2e322cfcf0b1fe823e0b576971b178a65244fb0af9d',
  files: {
    'AMDFamily17.bin': 'dae74615761b78bdf064dfb3e136252ddcc6fc727d88f14738d0e5800d427a91',
    'IntelMSR.bin': '30a5a302283de1e080dfee99e686eca91d7e53e911095cb91a320fb961f1ce12'
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function fetchChecked(url, expected) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (sha256(bytes) !== expected) throw new Error(`${url}: checksum mismatch`)
  return bytes
}

/** A file already in place with the right checksum is kept: no download on every build. */
async function haveChecked(path, expected) {
  return existsSync(path) && sha256(await readFile(path)) === expected
}

await mkdir(out, { recursive: true })

const windir = process.env.SystemRoot ?? 'C:\\Windows'
const csc = join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
execFileSync(csc, [
  '-nologo', '-optimize+', '-platform:x64', '-target:exe',
  '-reference:System.ServiceProcess.dll',
  `-out:${join(out, 'basaltctl-sensors.exe')}`,
  join(root, 'sensors', 'basaltctl-sensors.cs')
], { stdio: 'inherit' })

const setupPath = join(out, 'PawnIO_setup.exe')
if (!(await haveChecked(setupPath, SETUP.sha256))) await writeFile(setupPath, await fetchChecked(SETUP.url, SETUP.sha256))

const wanted = Object.entries(MODULES.files)
const missing = []
for (const [name, hash] of wanted) if (!(await haveChecked(join(out, name), hash))) missing.push(name)
if (missing.length) {
  const tmp = await mkdtemp(join(tmpdir(), 'pawnio-modules-'))
  try {
    const zip = join(tmp, 'modules.zip')
    await writeFile(zip, await fetchChecked(MODULES.url, MODULES.sha256))
    // Windows' own bsdtar: Git's GNU tar on PATH cannot read zips.
    execFileSync(join(windir, 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp, ...missing, 'COPYING'])
    for (const name of missing) {
      const bytes = await readFile(join(tmp, name))
      if (sha256(bytes) !== MODULES.files[name]) throw new Error(`${name}: checksum mismatch`)
      await writeFile(join(out, name), bytes)
    }
    await copyFile(join(tmp, 'COPYING'), join(out, 'PawnIO-modules-COPYING.txt'))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

await writeFile(join(out, 'README.txt'), [
  'basaltctl-sensors.exe reads the CPU power for basaltctl, through the PawnIO driver.',
  'PawnIO (GPL-2.0 with a linking exception): https://pawnio.eu, source https://github.com/namazso/PawnIO',
  'PawnIO modules AMDFamily17.bin and IntelMSR.bin (GPL-2.0): https://github.com/namazso/PawnIO.Modules, release 0.2.12',
  ''
].join('\r\n'))
console.log(`sensors built in ${out}`)
