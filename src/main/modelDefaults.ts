import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelDefaults, ReasoningInfo } from '@shared/ipc'
import { run } from './util/exec'

/**
 * Reads a pack's sampling defaults with Basalt's own code (tools/model_file.py and serve/engine/modelfile.py,
 * as `basalt serve` does), so a change of the file format follows Basalt. Only the meta section is read: a
 * fraction of a second, nothing loaded.
 */
const SCRIPT = [
  'import json, sys',
  'root, path = sys.argv[1], sys.argv[2]',
  "sys.path[:0] = [root, root + '/tools']",
  'from model_file import ModelFile',
  'from serve.engine.modelfile import sampling_defaults',
  "print(json.dumps(sampling_defaults(json.loads(ModelFile(path).read('meta')))))"
].join('\n')

const cache = new Map<string, ModelDefaults>()

export async function readModelDefaults(basaltDir: string, modelPath: string): Promise<ModelDefaults> {
  let key: string
  try {
    const s = await stat(modelPath)
    key = `${modelPath.toLowerCase()}|${s.size}|${s.mtimeMs}`
  } catch {
    return { sampling: {}, error: 'The model file is not there.' }
  }
  const hit = cache.get(key)
  if (hit) return hit
  const python = join(basaltDir, '.venv', 'Scripts', 'python.exe')
  const r = await run(python, ['-I', '-c', SCRIPT, basaltDir, modelPath], { cwd: basaltDir, timeoutMs: 20_000 })
  if (r.code !== 0) {
    const last = (r.stderr.trim().split(/\r?\n/).pop() ?? '').trim()
    return { sampling: {}, error: r.spawnError ? 'No Python environment in the Basalt folder.' : `Could not read the model's defaults${last ? `: ${last}` : '.'}` }
  }
  try {
    const result: ModelDefaults = { sampling: JSON.parse(r.stdout) as Record<string, number>, error: null }
    cache.set(key, result)
    return result
  } catch {
    return { sampling: {}, error: "Could not read the model's defaults." }
  }
}

interface ModelsResponse {
  data?: { id?: string; reasoning?: { supported_efforts?: string[]; default_effort?: string | null } }[]
}

/** The reasoning levels from a running Basalt's /v1/models (one model per profile, so its one row). */
export async function fetchReasoning(port: number, apiKey: string | null): Promise<ReasoningInfo | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`, {
      signal: AbortSignal.timeout(3000),
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
    })
    if (!res.ok) return null
    const row = ((await res.json()) as ModelsResponse).data?.find((m) => m.reasoning?.supported_efforts)
    if (!row?.reasoning?.supported_efforts) return null
    return { supported: row.reasoning.supported_efforts, default: row.reasoning.default_effort ?? null }
  } catch {
    return null
  }
}
