import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** `name==version` pins from a requirements file; comments and other lines are skipped. */
export function parseRequirements(text: string): { name: string; version: string }[] {
  const out: { name: string; version: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const m = /^([A-Za-z0-9._-]+)\s*==\s*([^\s;]+)/.exec(line)
    if (m?.[1] && m[2]) out.push({ name: m[1], version: m[2] })
  }
  return out
}

/** The requirement lines of a requirements file, without comments and pip options. */
export function requirementLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter((l) => l && !l.startsWith('-'))
}

/** The `dependencies` array of pyproject.toml's [project] table. Basalt's is one quoted pin per line. */
export function pyprojectDependencies(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim())
  const start = lines.indexOf('[project]')
  if (start < 0) return []
  const out: string[] = []
  let inList = false
  for (let line of lines.slice(start + 1)) {
    if (!inList) {
      if (line.startsWith('[')) break
      const m = /^dependencies\s*=\s*\[(.*)$/.exec(line)
      if (!m) continue
      inList = true
      line = m[1] ?? ''
    }
    for (const q of line.matchAll(/"([^"]+)"|'([^']+)'/g)) out.push((q[1] ?? q[2]) as string)
    if (line.includes(']')) break
  }
  return out
}

export interface Requirements {
  /** The file they come from, for messages. */
  file: string
  /** Requirement strings to hand to pip, like "numpy==2.5.3". */
  specs: string[]
}

/**
 * Basalt's Python packages: requirements.txt up to 0.7.x, the [project] dependencies of pyproject.toml
 * (which uv.lock pins for `uv sync`) from 0.8.0. Null when the folder has neither.
 */
export async function readRequirements(dir: string): Promise<Requirements | null> {
  const txt = await readFile(join(dir, 'requirements.txt'), 'utf8').catch(() => null)
  if (txt !== null) return { file: 'requirements.txt', specs: requirementLines(txt) }
  const toml = await readFile(join(dir, 'pyproject.toml'), 'utf8').catch(() => null)
  if (toml !== null) return { file: 'pyproject.toml', specs: pyprojectDependencies(toml) }
  return null
}
