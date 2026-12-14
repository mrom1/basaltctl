import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { BenchResult, Profile } from '@shared/settings'
import type { Report } from './fixes'
import { benchEngineArgs } from './profiles'
import { killTree, lineSplitter } from './util/exec'

/** Rows of basalt-bench's markdown table: `| tg conv | 462 ± 7 | 66.5 | 2.37 |` → { "tg conv": 462 }. */
export function parseBenchTable(text: string): Record<string, number> {
  const rates: Record<string, number> = {}
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length < 4) continue
    const name = cells[1] ?? ''
    const value = /^([\d,]+(?:\.\d+)?)/.exec(cells[2] ?? '')
    if (!name || name === 'test' || /^-+$/.test(name) || !value?.[1]) continue
    rates[name] = Number(value[1].replace(/,/g, ''))
  }
  return rates
}

/**
 * Runs basalt-bench with a profile's engine settings: the decode fixtures (conversation,
 * structured output, prose) and a 16K-token prompt read, once each. Needs the GPU to itself.
 */
export async function runBench(basaltDir: string, profile: Profile, basaltVersion: string | null, report: Report, signal: AbortSignal): Promise<BenchResult> {
  const args = ['--model', profile.model, '-r', '1', '--', ...benchEngineArgs(profile)]
  const exe = join(basaltDir, 'bin', 'basalt-bench.exe')
  let stdout = ''
  report(`basalt-bench ${args.join(' ')}`, null)
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(exe, args, { cwd: basaltDir, windowsHide: true })
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
    child.stderr.on('data', lineSplitter((line) => report(line, null)))
    child.on('error', reject)
    child.on('close', resolve)
    signal.addEventListener('abort', () => void killTree(child.pid))
  })
  if (signal.aborted) throw new Error('Benchmark cancelled.')
  const rates = parseBenchTable(stdout)
  if (code !== 0 || Object.keys(rates).length === 0) throw new Error(`basalt-bench failed (exit code ${code}). ${stdout.trim().slice(-400)}`)
  report('Benchmark finished', 1)
  return { id: randomUUID(), profileId: profile.id, profileName: profile.name, at: new Date().toISOString(), basaltVersion, rates, args }
}
