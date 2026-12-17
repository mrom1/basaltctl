import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LogLine, ServerState } from '../../src/shared/ipc'
import { parseSettings, type Settings } from '../../src/shared/settings'
import { ServerManager } from '../../src/main/server'

// A stand-in Basalt: a copy of node.exe named basalt.exe. The server starts it as `basalt.exe serve --config
// <file>` in the Basalt folder, so node runs the file "serve" there, which just stays alive. Nothing listens,
// so the server stays "starting"; that is all these tests need.
let dir: string
let settings: Settings
const PORT = 18199

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bctl-server-'))
  await mkdir(join(dir, 'bin'))
  await copyFile(process.execPath, join(dir, 'bin', 'basalt.exe'))
  await writeFile(join(dir, 'serve'), 'setTimeout(() => {}, 60_000)\n')
  await writeFile(join(dir, 'm.basalt'), '')
  settings = parseSettings({
    version: 1, basaltDir: dir, activeProfileId: 'p1',
    profiles: [{ id: 'p1', name: 'Test', model: join(dir, 'm.basalt'), alias: 'test', port: PORT }]
  }).data!
})
afterAll(() => rm(dir, { recursive: true, force: true }))

/** basalt.exe processes started from this test's folder. */
function running(): number {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.ExecutablePath -like '${dir}*' }).Count`], { encoding: 'utf8' })
  return Number(out.trim())
}

function manager(): { server: ServerManager; states: ServerState[]; lines: LogLine[] } {
  const states: ServerState[] = []
  const lines: LogLine[] = []
  const server = new ServerManager({ getSettings: () => settings, onState: (s) => states.push(s), onLog: (l) => lines.push(...l), notify: () => {} })
  return { server, states, lines }
}

describe.runIf(process.platform === 'win32')('server start and stop', () => {
  it('two starts at once leave one Basalt running, and stop ends it', async () => {
    const { server } = manager()
    await Promise.all([server.start('p1'), server.start('p1')])
    expect(running()).toBe(1)
    expect(server.getState().status).toBe('starting')
    await server.stop()
    expect(running()).toBe(0)
    expect(server.getState().status).toBe('stopped')
    server.stopExternalPoll()
  }, 60_000)

  it('a stop that arrives during the checks still stops the start', async () => {
    const { server } = manager()
    const start = server.start('p1')
    const stop = server.stop('user')
    await Promise.all([start, stop])
    expect(running()).toBe(0)
    expect(server.getState().status).toBe('stopped')
    server.stopExternalPoll()
  }, 60_000)

  it('a basalt.exe that cannot be started ends the start as failed, not stuck', async () => {
    const dir2 = await mkdtemp(join(tmpdir(), 'bctl-spawn-'))
    // A folder named basalt.exe: the checks pass, the spawn fails without a pid.
    await mkdir(join(dir2, 'bin', 'basalt.exe'), { recursive: true })
    await writeFile(join(dir2, 'm.basalt'), '')
    const s2 = parseSettings({
      version: 1, basaltDir: dir2, activeProfileId: 'p1',
      profiles: [{ id: 'p1', name: 'T', model: join(dir2, 'm.basalt'), alias: 't', port: PORT + 1 }]
    }).data!
    const server = new ServerManager({ getSettings: () => s2, onState: () => {}, onLog: () => {}, notify: () => {} })
    await server.start('p1')
    // The spawn error lands on a later tick; wait for the state to settle.
    let st = server.getState()
    for (let i = 0; i < 40 && st.status === 'starting'; i++) {
      await new Promise((r) => setTimeout(r, 50))
      st = server.getState()
    }
    expect(st.status).toBe('failed')
    expect(st.error).toContain('Could not start basalt.exe')
    server.stopExternalPoll()
    await rm(dir2, { recursive: true, force: true })
  }, 30_000)
})
