import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { BasaltInstall } from '@shared/ipc'

/** NTSTATUS STATUS_DLL_NOT_FOUND as an exit code: basalt.exe exits with it, silently, when
 *  the CUDA 13 runtime or cuBLAS DLLs are not on PATH (Basalt docs/platforms.md). */
const STATUS_DLL_NOT_FOUND = -1073741515

export function basaltExe(dir: string): string {
  return join(dir, 'bin', 'basalt.exe')
}

export async function inspectBasalt(dir: string): Promise<BasaltInstall> {
  const exe = basaltExe(dir)
  try {
    await access(exe)
  } catch {
    return { dir, found: false, version: null, error: `No bin\\basalt.exe in ${dir}` }
  }

  return new Promise((resolve) => {
    execFile(exe, ['--version'], { timeout: 15000, windowsHide: true }, (error, stdout) => {
      if (!error) {
        resolve({ dir, found: true, version: stdout.trim() || null, error: null })
        return
      }
      const code = (error as { code?: unknown }).code
      const message =
        code === STATUS_DLL_NOT_FOUND
          ? 'basalt.exe could not start: the CUDA 13 runtime (cudart, cuBLAS) is not on PATH.'
          : `basalt.exe --version failed: ${error.message}`
      resolve({ dir, found: true, version: null, error: message })
    })
  })
}
