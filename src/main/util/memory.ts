import { freemem, totalmem } from 'node:os'
import { run } from './exec'

/** RAM (working set) of a process and every process it started, MiB; null when it cannot be read. */
export async function processTreeRamMib(pid: number): Promise<number | null> {
  // Basalt is basalt.exe with its Python server and the engine as children.
  const script =
    `$all = Get-CimInstance Win32_Process; $ids = @(${Math.trunc(pid)}); $grew = $true;` +
    'while ($grew) { $grew = $false; foreach ($p in $all) { if ($ids -contains $p.ParentProcessId -and $ids -notcontains $p.ProcessId) { $ids += $p.ProcessId; $grew = $true } } };' +
    '($all | Where-Object { $ids -contains $_.ProcessId } | Measure-Object WorkingSetSize -Sum).Sum'
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 20_000 })
  const bytes = Number(r.stdout.trim())
  return r.code === 0 && Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1048576) : null
}

/** Free and total RAM of the PC, MiB. */
export function ramMib(): { freeMib: number; totalMib: number } {
  return { freeMib: Math.round(freemem() / 1048576), totalMib: Math.round(totalmem() / 1048576) }
}
