import { describe, expect, it, vi } from 'vitest'
import type { GpuSample, PowerAlert } from '../../src/shared/ipc'
import { limitScript, overMargin, parseLimitLine, PowerWatch } from '../../src/main/powerLimit'

const UUID = 'GPU-1a2b3c4d-0000-1111-2222-333344445555'

describe('parseLimitLine', () => {
  it('reads the limit and the range the driver allows', () => {
    expect(parseLimitLine(`0, ${UUID}, NVIDIA GeForce RTX 5090, 402.50, 575.00, 400.00, 600.00`)).toEqual({
      index: 0, uuid: UUID, name: 'NVIDIA GeForce RTX 5090', limitW: 402.5, defaultW: 575, minW: 400, maxW: 600, adjustable: true
    })
  })

  it('marks a card without power management as not adjustable', () => {
    expect(parseLimitLine(`0, ${UUID}, Laptop GPU, [N/A], [N/A], [N/A], [N/A]`)?.adjustable).toBe(false)
    expect(parseLimitLine('garbage')).toBeNull()
  })
})

describe('limitScript', () => {
  it('sets each card, then registers the startup task with the kept limits', () => {
    const s = limitScript('C:\\Windows\\System32\\nvidia-smi.exe', [{ uuid: UUID, watts: 400 }], [{ uuid: UUID, watts: 400 }], 'C:\\t\\r.json')
    expect(s).toContain(`& $smi -i '${UUID}' -pl 400`)
    expect(s).toContain(`-Argument '-i ${UUID} -pl 400'`)
    expect(s).toContain('Register-ScheduledTask')
    expect(s).toContain("-UserId 'SYSTEM'")
    expect(s).not.toContain('Unregister-ScheduledTask')
  })

  it('removes the task when no limit is kept', () => {
    const s = limitScript('smi', [{ uuid: UUID, watts: 575 }], [], 'r.json')
    expect(s).toContain('Unregister-ScheduledTask')
    expect(s).not.toContain('Register-ScheduledTask -TaskName')
  })

  it('refuses anything but a card id and a positive number', () => {
    expect(() => limitScript('smi', [{ uuid: "GPU-1'; Remove-Item x", watts: 400 }], [], 'r.json')).toThrow()
    expect(() => limitScript('smi', [{ uuid: UUID, watts: Number.NaN }], [], 'r.json')).toThrow()
  })
})

describe('PowerWatch', () => {
  const sample = (t: number, powerW: number, limitW = 400): GpuSample => ({ t, index: 0, name: 'RTX 5090', powerW, memUsedMib: 0, memTotalMib: 0, utilPct: null, tempC: null, limitW, uuid: UUID })
  const setup = (targets: Record<string, number> = { [UUID]: 400 }): { watch: PowerWatch; changes: PowerAlert[][]; notify: ReturnType<typeof vi.fn> } => {
    const changes: PowerAlert[][] = []
    const notify = vi.fn()
    const watch = new PowerWatch({ targets: () => targets, enabled: () => true, onChange: (a) => changes.push(a), notify })
    return { watch, changes, notify }
  }
  /** One reading a second from `from` (seconds) for `seconds`. */
  const feed = (watch: PowerWatch, from: number, seconds: number, draw: (i: number) => number, limitW = 400): void => {
    for (let i = 0; i < seconds; i++) watch.onSamples([sample((from + i) * 1000, draw(i), limitW)])
  }

  it('lets a 400 W card read 405 W, and short peaks well over', () => {
    const { watch, changes } = setup()
    feed(watch, 0, 120, (i) => (i % 10 === 0 ? 470 : 405))
    expect(changes).toEqual([])
    expect(overMargin(400)).toBe(20)
  })

  it('warns once a card stays clearly over for 15 s, and clears when it is back', () => {
    const { watch, changes, notify } = setup()
    feed(watch, 0, 10, () => 450)
    expect(watch.alerts()).toEqual([])
    feed(watch, 10, 10, () => 450)
    expect(watch.alerts()).toMatchObject([{ kind: 'over', targetW: 400, drawW: 450 }])
    expect(notify).toHaveBeenCalledTimes(1)
    feed(watch, 20, 30, () => 380)
    expect(watch.alerts()).toEqual([])
    expect(changes).toHaveLength(2)
  })

  it('warns when the limit is no longer in place for a minute, not at once', () => {
    const { watch, notify } = setup()
    feed(watch, 0, 40, () => 300, 575)
    expect(watch.alerts()).toEqual([])
    feed(watch, 40, 30, () => 300, 575)
    expect(watch.alerts()).toMatchObject([{ kind: 'reset', limitW: 575, targetW: 400 }])
    expect(notify.mock.calls[0]?.[0]).toBe('GPU power limit not in place')
    // Set again: clears with the next reading.
    feed(watch, 70, 1, () => 300, 402.5)
    expect(watch.alerts()).toEqual([])
  })

  it('starts over when the limit changes, so the old readings do not count against it', () => {
    const targets: Record<string, number> = { [UUID]: 575 }
    const { watch } = setup(targets)
    feed(watch, 0, 20, () => 560, 575)
    targets[UUID] = 400
    feed(watch, 20, 5, () => 400)
    expect(watch.alerts()).toEqual([])
  })

  it('does not notify again for the same warning within half an hour', () => {
    const { watch, notify } = setup()
    feed(watch, 0, 20, () => 450)
    feed(watch, 20, 30, () => 380)
    feed(watch, 50, 20, () => 450)
    expect(watch.alerts()).toHaveLength(1)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('watches only cards with a limit set in basaltctl', () => {
    const { watch, changes } = setup({})
    feed(watch, 0, 90, () => 600, 575)
    expect(changes).toEqual([])
  })
})
