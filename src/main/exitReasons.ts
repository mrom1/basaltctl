import type { LogLine } from '@shared/ipc'

/** NTSTATUS STATUS_DLL_NOT_FOUND, as Node reports it signed and unsigned. */
const DLL_NOT_FOUND = new Set([-1073741515, 3221225781])

/**
 * A plain-language reason for a Basalt process that ended before or after it was ready, from its
 * exit code and the last lines it printed.
 */
export function explainExit(code: number | null, lines: LogLine[], wasReady: boolean): string {
  if (code !== null && DLL_NOT_FOUND.has(code)) {
    return 'basalt.exe could not start because a DLL is missing: the CUDA 13 runtime (cudart64_13.dll, cublas64_13.dll) is not on PATH. Run the startup checks for details.'
  }

  const texts = lines.map((l) => l.text)
  // Basalt prints the specific reason first ("model 'x': --config ...: --foo is not an engine flag")
  // and then a summary ("no model passed its checks"); the specific lines are the useful ones.
  const specific = [...new Set(texts.filter((t) => /\berror:/i.test(t) && !GENERIC.test(t)).map(tidy))]
  const errorLine = [...texts].reverse().find((t) => /\berror\b|Error:|Traceback|exception|failed/i.test(t))

  if (code === 2 && (specific.length || errorLine)) {
    return `Basalt refused the configuration: ${specific.length ? specific.slice(0, 3).join('; ') : tidy(errorLine as string)}`
  }
  if (texts.some((t) => /out of memory|cudaErrorMemoryAllocation|CUDA_ERROR_OUT_OF_MEMORY/i.test(t))) {
    return 'The GPU ran out of memory. Lower the context, the slots, or raise the VRAM reserve only if other programs need it; close other GPU programs.'
  }
  if (texts.some((t) => /address already in use|only one usage of each socket address/i.test(t))) {
    return 'The port is already in use by another program.'
  }
  const crash = [...texts].reverse().find((t) => t.includes('basalt crash:'))
  if (crash) return `The engine crashed: ${tidy(crash)}`

  const what = wasReady ? 'Basalt stopped unexpectedly' : 'Basalt exited before the model was ready'
  const codeText = code === null ? '' : ` (exit code ${code})`
  return errorLine ? `${what}${codeText}: ${tidy(errorLine)}` : `${what}${codeText}.`
}

const GENERIC = /no model passed its checks/i

function tidy(line: string): string {
  return line
    .replace(/^\[server\]\s*/, '')
    .replace(/^error:\s*/i, '')
    // The generated config's path says nothing the user can act on.
    .replace(/--config \S+?\.json:\s*/, '')
    .trim()
}
