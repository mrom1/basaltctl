import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CpuSensorClient, elevateScript, parseReading, parseScQuery, runSensorSetup, SENSOR_PIPE } from '../../src/main/cpuSensor'

const line = (o: Record<string, unknown>): string => JSON.stringify({ v: 1, version: '1.0.0', t: 1000, vendor: 'amd', packageW: 61.5, dramW: null, error: null, ...o })

class FakeSocket extends EventEmitter {
  destroyed = false
  destroy(): void {
    this.destroyed = true
    this.emit('close')
  }
}

describe('cpu sensor', () => {
  afterEach(() => vi.useRealTimers())

  it('parses the service lines and rejects anything else', () => {
    expect(parseReading(line({}))).toEqual({ t: 1000, version: '1.0.0', vendor: 'amd', packageW: 61.5, dramW: null, error: null })
    expect(parseReading(line({ vendor: 'intel', dramW: 3.2 }))).toMatchObject({ vendor: 'intel', dramW: 3.2 })
    expect(parseReading(line({ packageW: null, error: 'PawnIO is not installed' }))).toMatchObject({ packageW: null, error: 'PawnIO is not installed' })
    expect(parseReading(line({ packageW: -5, vendor: 'via' }))).toMatchObject({ packageW: null, vendor: null })
    expect(parseReading(line({ v: 2 }))).toBeNull()
    expect(parseReading('not json')).toBeNull()
  })

  it('reads the service state from sc query', () => {
    expect(parseScQuery({ code: 1060, stdout: '' })).toEqual({ installed: false, running: false })
    expect(parseScQuery({ code: 0, stdout: 'SERVICE_NAME: basaltctl-sensors\n        STATE              : 4  RUNNING \n' })).toEqual({ installed: true, running: true })
    expect(parseScQuery({ code: 0, stdout: '        STATE              : 1  STOPPED \n' })).toEqual({ installed: true, running: false })
  })

  it('hands on readings, keeps the newest while fresh, and reconnects after the pipe closes', () => {
    vi.useFakeTimers()
    let now = 10_000
    const sockets: FakeSocket[] = []
    const paths: string[] = []
    const got: number[] = []
    const client = new CpuSensorClient((r) => got.push(r.packageW ?? -1), {
      connect: (path) => {
        paths.push(path)
        const s = new FakeSocket()
        sockets.push(s)
        return s as unknown as Socket
      },
      now: () => now,
      retryMs: 5000
    })
    client.start()
    expect(paths).toEqual([SENSOR_PIPE])
    sockets[0]!.emit('data', Buffer.from(`${line({ packageW: 60 })}\nnoise\n`))
    expect(got).toEqual([60])
    expect(client.latest()?.packageW).toBe(60)
    now += 4000
    expect(client.latest()).toBeNull() // gone quiet

    sockets[0]!.emit('error', new Error('broken'))
    sockets[0]!.emit('close')
    expect(client.connected).toBe(false)
    vi.advanceTimersByTime(4999)
    expect(sockets).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(sockets).toHaveLength(2)

    client.stop()
    expect(sockets[1]!.destroyed).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(sockets).toHaveLength(2) // no reconnect after stop
  })

  it('splits a line that arrives in pieces', () => {
    const sockets: FakeSocket[] = []
    const got: number[] = []
    const client = new CpuSensorClient((r) => got.push(r.packageW ?? -1), {
      connect: () => {
        const s = new FakeSocket()
        sockets.push(s)
        return s as unknown as Socket
      }
    })
    client.start()
    const full = `${line({ packageW: 42.5 })}\n`
    sockets[0]!.emit('data', Buffer.from(full.slice(0, 20)))
    expect(got).toEqual([])
    sockets[0]!.emit('data', Buffer.from(full.slice(20)))
    expect(got).toEqual([42.5])
    client.stop()
  })

  it('builds the elevation script with quoted paths', () => {
    const s = elevateScript("C:\\It's here\\basaltctl-sensors.exe", ['install', 'C:\\a b\\PawnIO_setup.exe'])
    expect(s).toContain("-FilePath 'C:\\It''s here\\basaltctl-sensors.exe'")
    expect(s).toContain(`-ArgumentList @('"' + 'install' + '"', '"' + 'C:\\a b\\PawnIO_setup.exe' + '"')`)
    expect(s).toContain('-Verb RunAs')
    expect(s).toContain('exit 1223')
  })

  describe('setup', () => {
    let dir: string
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true })
    })

    const withExe = async (): Promise<string> => {
      dir = await mkdtemp(join(tmpdir(), 'bctl-sensors-'))
      await writeFile(join(dir, 'basaltctl-sensors.exe'), '')
      return dir
    }

    /** A fake powershell: decodes the script, finds the result file argument and writes it as the exe would. */
    const fakeExec = (write: string | null, code: number, stderr = '') => async (_file: string, args: string[]) => {
      const script = Buffer.from(args[args.length - 1]!, 'base64').toString('utf16le')
      const file = /'([^']*basaltctl-sensors-[^']*\.json)'/.exec(script)?.[1]
      if (write !== null && file) await writeFile(file, write)
      return { code, stdout: '', stderr, spawnError: null }
    }

    it('reports success from the result file', async () => {
      const d = await withExe()
      expect(await runSensorSetup(d, 'install', fakeExec('{"ok":true,"error":null}', 0))).toEqual({ ok: true, cancelled: false, error: null })
    })

    it('reports a "No" at the Windows prompt as cancelled', async () => {
      const d = await withExe()
      expect(await runSensorSetup(d, 'install', fakeExec(null, 1223))).toEqual({ ok: false, cancelled: true, error: null })
    })

    it('passes on the error the elevated program wrote, or what PowerShell said', async () => {
      const d = await withExe()
      expect(await runSensorSetup(d, 'uninstall', fakeExec('{"ok":false,"error":"sc delete failed (5)"}', 1))).toEqual({ ok: false, cancelled: false, error: 'sc delete failed (5)' })
      expect(await runSensorSetup(d, 'install', fakeExec(null, 1, 'This command cannot be run.'))).toEqual({ ok: false, cancelled: false, error: 'This command cannot be run.' })
    })

    it('says so when the program is missing', async () => {
      dir = await mkdtemp(join(tmpdir(), 'bctl-sensors-'))
      const r = await runSensorSetup(dir, 'install', fakeExec(null, 0))
      expect(r.ok).toBe(false)
      expect(r.error).toContain('missing')
    })
  })
})
