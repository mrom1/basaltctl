import { networkInterfaces } from 'node:os'
import type { ClientsInfo, ClientTestResult, ServerState } from '@shared/ipc'
import type { Settings } from '@shared/settings'

/** IPv4 addresses other machines on the network can reach this one at. */
export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address)
  }
  return out
}

/**
 * Connection details of the running server, else of the active profile. A Basalt started outside this
 * window has no profile id: the profile on its port (likely the one another basaltctl window started)
 * gives the context and network settings.
 */
export function clientsInfo(settings: Settings, server: ServerState): ClientsInfo | null {
  const running = server.status === 'ready' || server.status === 'external'
  const byId = (id: string | null): Settings['profiles'][number] | undefined => settings.profiles.find((p) => p.id === id)
  const external = server.status === 'external' ? settings.profiles.filter((p) => p.port === server.port) : []
  const profile = (external.length ? (external.find((p) => p.id === settings.activeProfileId) ?? external[0]) : undefined)
    ?? byId(server.profileId ?? settings.activeProfileId) ?? settings.profiles[0]
  if (!profile && !running) return null
  const port = (running ? server.port : null) ?? profile?.port ?? 8090
  const lan = profile?.lan ?? false
  return {
    port,
    alias: server.status === 'external' ? (server.profileName ?? profile?.alias ?? 'model') : (profile?.alias ?? 'model'),
    contextLength: profile?.maxContext ?? 8192,
    apiKey: lan ? settings.lanKey : null,
    lan,
    lanAddresses: lan ? lanAddresses() : [],
    running
  }
}

/**
 * Sends one short streamed chat request, as a client would, and measures time to first token
 * and decode speed. Thinking is off so the answer starts at once.
 */
export async function testClient(port: number, alias: string, apiKey: string | null): Promise<ClientTestResult> {
  const started = performance.now()
  let ttft: number | null = null
  let reply = ''
  let outputTokens: number | null = null
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(120_000),
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({
        model: alias,
        messages: [{ role: 'user', content: 'In one sentence: what are you, and are you ready to help?' }],
        max_tokens: 96,
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: 'none'
      })
    })
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '')
      return { ok: false, reply: '', ttftMs: null, totalMs: performance.now() - started, outputTokens: null, tokensPerSecond: null, error: `HTTP ${res.status}: ${text.slice(0, 300)}` }
    }
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const events = buffer.split('\n')
      buffer = events.pop() ?? ''
      for (const line of events) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') continue
        try {
          const json = JSON.parse(data) as { choices?: { delta?: { content?: string } }[]; usage?: { completion_tokens?: number } }
          const piece = json.choices?.[0]?.delta?.content
          if (piece) {
            ttft ??= performance.now() - started
            reply += piece
          }
          if (json.usage?.completion_tokens) outputTokens = json.usage.completion_tokens
        } catch {
          // keep-alive comments and partial events
        }
      }
    }
    const totalMs = performance.now() - started
    const decodeMs = ttft === null ? null : totalMs - ttft
    return {
      ok: reply.length > 0,
      reply: reply.trim(),
      ttftMs: ttft,
      totalMs,
      outputTokens,
      tokensPerSecond: outputTokens && decodeMs && decodeMs > 0 ? (outputTokens / decodeMs) * 1000 : null,
      error: reply ? null : 'The server answered with no text.'
    }
  } catch (error) {
    return { ok: false, reply, ttftMs: ttft, totalMs: performance.now() - started, outputTokens, tokensPerSecond: null, error: (error as Error).message }
  }
}
