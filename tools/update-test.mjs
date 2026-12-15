// Tests the self-update end to end, on this PC only, before a release: published versions of basaltctl update
// themselves to the exe just built in dist\, served by a local stand-in for GitHub's releases API
// (BASALTCTL_UPDATE_API, which every published version reads). The update is carried out by the *old*
// version's helper, so only a run from the published exes shows what users get.
//
//   npm version patch --no-git-tag-version; npm run dist      # the version to release, built
//   node tools/update-test.mjs                                # every scenario below
//   node tools/update-test.mjs --keep                         # leave the test folders for a look
//   node tools/update-test.mjs --new=<path>\basaltctl-0.3.0-portable.exe   # another exe as the update
//
// Each scenario copies a published exe into its own folder (with a space in the path), starts it hidden with
// its own settings and user data, has it download and install the new exe like the Updates page does, then
// checks which files the folder holds afterwards and which version answers. Test instances are found and
// ended by their user-data folder, so a basaltctl you run yourself is never touched.
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const REPO = 'mrom1/basaltctl'
const root = join(import.meta.dirname, '..')
const keep = process.argv.includes('--keep')
const given = process.argv.find((a) => a.startsWith('--new='))?.slice('--new='.length)
const version = given ? (/^basaltctl-(.+)-portable\.exe$/i.exec(basename(given))?.[1] ?? '') : JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const newExe = given ?? join(root, 'dist', `basaltctl-${version}-portable.exe`)
if (!version) throw new Error('--new must be named like a release: basaltctl-<version>-portable.exe')
if (!existsSync(newExe)) throw new Error(`${newExe} is missing: run npm run dist first.`)

const base = join(tmpdir(), 'basaltctl update test')
const cache = join(tmpdir(), 'basaltctl-update-test-cache')
mkdirSync(cache, { recursive: true })
rmSync(base, { recursive: true, force: true })

const older = (a, b) => {
  const n = (v) => v.replace(/^v/, '').split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  const [x, y] = [n(a), n(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]
  return false
}

// ---- The published exes, downloaded once
const releases = (await (await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { headers: { 'User-Agent': 'basaltctl-update-test' } })).json())
  .filter((r) => !r.draft && !r.prerelease && older(r.tag_name, version))
  .map((r) => ({ version: r.tag_name.replace(/^v/, ''), asset: r.assets.find((a) => /^basaltctl-.+-portable\.exe$/i.test(a.name)) }))
  .filter((r) => r.asset)
  .sort((a, b) => (older(a.version, b.version) ? -1 : 1))
if (!releases.length) throw new Error(`No published release older than ${version}.`)
async function published(r) {
  const path = join(cache, r.asset.name)
  if (!existsSync(path) || statSync(path).size !== r.asset.size) {
    console.log(`downloading ${r.asset.name}`)
    writeFileSync(path, Buffer.from(await (await fetch(r.asset.browser_download_url)).arrayBuffer()))
  }
  return path
}

// ---- The stand-in for GitHub: one release, the new exe
const sha256 = await new Promise((resolve, reject) => {
  const h = createHash('sha256')
  createReadStream(newExe).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject)
})
const size = statSync(newExe).size
const server = createServer((req, res) => {
  if (req.url.startsWith(`/repos/${REPO}/releases`)) {
    const port = server.address().port
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify([{
      tag_name: `v${version}`, body: 'Local update test', draft: false, prerelease: false, published_at: new Date().toISOString(),
      html_url: `https://github.com/${REPO}`,
      assets: [{ name: `basaltctl-${version}-portable.exe`, browser_download_url: `http://127.0.0.1:${port}/new.exe`, size, digest: `sha256:${sha256}` }]
    }]))
  } else if (req.url === '/new.exe') {
    res.setHeader('Content-Length', size)
    createReadStream(newExe).pipe(res)
  } else {
    res.statusCode = 404
    res.end()
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const api = `http://127.0.0.1:${server.address().port}`

// ---- Talking to a test instance over DevTools
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(port, expression, timeoutMs = 60_000) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools') && !t.url.startsWith('http://127.0.0.1'))
  if (!page) throw new Error('no app window yet')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools connection failed')) })
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs)
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data)
        if (msg.id !== 1) return
        clearTimeout(timer)
        const r = msg.result
        if (r?.exceptionDetails) reject(new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
        else resolve(r?.result?.value)
      }
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
  } finally {
    ws.close()
  }
}
async function until(what, fn, timeoutMs) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) {
      last = e
    }
    await sleep(1000)
  }
  throw new Error(`${what} did not happen within ${timeoutMs / 1000} s${last ? ` (${last.message})` : ''}`)
}
function endInstances(marker) {
  // Every process whose command line names this scenario's user-data folder: the launcher and the app.
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:UT_MARKER) -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, UT_MARKER: marker }, stdio: 'ignore' })
}

// ---- The scenarios
const latest = releases.at(-1)
// What an update by 0.1.0 or 0.2.0 left: a newer exe still carrying the oldest release's name. Those updates
// installed at most 0.3.0; from 0.3.1 on an exe renames itself when it starts (covered by the cases above).
const stale = releases.filter((r) => older(r.version, '0.3.1')).at(-1)
const scenarios = [
  ...releases.map((r) => ({ name: `${r.version}, named as downloaded`, release: r, file: r.asset.name, expect: `basaltctl-${version}-portable.exe` })),
  ...(stale && stale !== releases[0] ? [{ name: `${stale.version} under ${releases[0].asset.name}`, release: stale, file: releases[0].asset.name, expect: `basaltctl-${version}-portable.exe` }] : []),
  // A name the user chose stays.
  { name: `${latest.version} renamed by the user`, release: latest, file: 'basaltctl.exe', expect: 'basaltctl.exe' }
]

let failed = 0
let port = 9450
for (const s of scenarios) {
  port++
  const dir = join(base, s.name.replace(/[^\w.-]+/g, '-'))
  const app = join(dir, 'app folder')
  const userData = join(dir, 'user-data')
  mkdirSync(app, { recursive: true })
  copyFileSync(await published(s.release), join(app, s.file))
  console.log(`\n== ${s.name}`)
  try {
    // Older versions read only the environment variable; newer ones also the switch, which outlives a restart.
    const args = [`--user-data=${userData}`, `--settings=${join(dir, 'settings.json')}`, '--offscreen', `--remote-debugging-port=${port}`, `--update-api=${api}`]
    spawn(join(app, s.file), args, { env: { ...process.env, BASALTCTL_UPDATE_API: api }, detached: true, stdio: 'ignore' }).unref()
    const before = await until('the old version answering', () => evaluate(port, 'api.checkAppUpdate()'), 90_000)
    console.log(`running ${before.current}; offered ${before.latest?.version ?? 'nothing'}${before.error ? `; error: ${before.error}` : ''}`)
    if (!before.newer) throw new Error('the update was not offered')
    const ready = await evaluate(port, 'api.downloadAppUpdate()', 180_000)
    if (!ready.downloaded) throw new Error('the download did not complete')
    // The app quits while this call runs; the restart comes from the helper.
    await evaluate(port, 'api.restartToUpdate()', 10_000).catch(() => {})
    const after = await until(`${version} answering`, async () => {
      const u = await evaluate(port, 'api.checkAppUpdate()', 10_000)
      return u.current === version ? u : null
    }, 120_000)
    // The helpers delete what they leave a few seconds after the restart; a rename on start restarts once more.
    await sleep(15_000)
    await until(`${version} answering after settling`, async () => (await evaluate(port, 'api.checkAppUpdate()', 10_000)).current === version, 60_000)
    const files = readdirSync(app)
    const ok = files.length === 1 && files[0] === s.expect
    console.log(`now running ${after.current}; folder holds: ${files.join(', ')}`)
    console.log(ok ? `PASS: ${s.expect}` : `FAIL: expected only ${s.expect}`)
    if (!ok) failed++
  } catch (e) {
    failed++
    console.log(`FAIL: ${e.message}; folder holds: ${readdirSync(app).join(', ')}`)
  } finally {
    endInstances(userData)
  }
}

server.close()
await sleep(2000)
if (!keep) rmSync(base, { recursive: true, force: true })
console.log(`\n${scenarios.length - failed} of ${scenarios.length} passed${keep ? `; folders kept in ${base}` : ''}`)
process.exit(failed ? 1 : 0)
