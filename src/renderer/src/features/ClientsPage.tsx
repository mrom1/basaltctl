import { useEffect, useState } from 'react'
import type { ClientsInfo, ClientTestResult } from '@shared/ipc'
import { Button, Copyable, formatNumber, Section, Tabs } from '../components/ui'
import { useApp } from '../store'

type Client = 'claude' | 'codex' | 'hermes' | 'openai' | 'test'

export function ClientsPage(): React.JSX.Element {
  const server = useApp((s) => s.server)
  const settings = useApp((s) => s.settings)
  const [info, setInfo] = useState<ClientsInfo | null>(null)
  const [tab, setTab] = useState<Client>('claude')
  const [result, setResult] = useState<ClientTestResult | null>(null)
  const [host, setHost] = useState('127.0.0.1')

  useEffect(() => {
    void window.api.clientsInfo().then(setInfo)
  }, [server?.status, server?.profileId, settings?.activeProfileId, settings?.profiles, settings?.lanKey])

  if (!info) return <div className="empty">Create a profile first; its port and model name go into the settings shown here.</div>

  const hosts = ['127.0.0.1', ...info.lanAddresses]
  const base = `http://${host}:${info.port}`
  const key = info.apiKey ?? 'local'

  const claudePs = [
    `$env:ANTHROPIC_BASE_URL = "${base}"`,
    `$env:ANTHROPIC_AUTH_TOKEN = "${key}"`,
    `$env:ANTHROPIC_MODEL = "${info.alias}"`,
    `$env:ANTHROPIC_DEFAULT_HAIKU_MODEL = "${info.alias}"`,
    `$env:ANTHROPIC_DEFAULT_SONNET_MODEL = "${info.alias}"`,
    `$env:ANTHROPIC_DEFAULT_OPUS_MODEL = "${info.alias}"`,
    'claude'
  ].join('\n')

  const hermesYaml = [
    'providers:',
    '  basalt:',
    `    api: ${base}/v1`,
    '    transport: chat_completions',
    ...(info.apiKey ? [`    api_key: ${info.apiKey}`] : []),
    `    default_model: ${info.alias}`,
    `    context_length: ${info.contextLength}`,
    '    # Basalt keeps a session in its own slot when the request names it.',
    '    session_affinity_header: x-session-id',
    '',
    'model:',
    '  provider: custom:basalt',
    `  default: ${info.alias}`
  ].join('\n')

  // Codex speaks the Responses API (/v1/responses), which Basalt serves. The provider goes into config.toml
  // beside whatever is there; a profile file selects it, so plain `codex` keeps its usual model.
  const codexProvider = [
    '[model_providers.basalt]',
    'name = "Basalt"',
    `base_url = "${base}/v1"`,
    'wire_api = "responses"',
    ...(info.apiKey ? ['env_key = "BASALT_API_KEY"'] : [])
  ].join('\n')
  const codexProfile = [
    'model_provider = "basalt"',
    `model = "${info.alias}"`,
    `model_context_window = ${info.contextLength}`,
    '# Codex summarises the conversation before it fills the context.',
    `model_auto_compact_token_limit = ${Math.floor(info.contextLength * 0.9)}`
  ].join('\n')
  const codexRun = [...(info.apiKey ? [`$env:BASALT_API_KEY = "${info.apiKey}"`] : []), 'codex --profile basalt'].join('\n')

  const curl =`$body = '{"model":"${info.alias}","messages":[{"role":"user","content":"Say hello."}],"max_tokens":32,"reasoning_effort":"none"}'\n(Invoke-RestMethod -Uri '${base}/v1/chat/completions' -Method Post -ContentType 'application/json'${info.apiKey ? ` -Headers @{ Authorization = 'Bearer ${info.apiKey}' }` : ''} -Body $body).choices[0].message.content`

  return (
    <>
      <Section label="Endpoint" aside={info.lanAddresses.length ? (
        <div className="row">
          {hosts.map((h) => <button key={h} className={`chip${h === host ? ' on' : ''}`} onClick={() => setHost(h)}>{h === '127.0.0.1' ? 'this PC' : h}</button>)}
        </div>
      ) : null}>
        <div className="kv-grid">
          <span className="muted">OpenAI API</span><span className="mono">{base}/v1</span>
          <span className="muted">Anthropic API</span><span className="mono">{base}</span>
          <span className="muted">Model name</span><span className="mono">{info.alias}</span>
          <span className="muted">Context</span><span className="mono">{formatNumber(info.contextLength)} tokens</span>
          <span className="muted">API key</span><span className="mono">{info.apiKey ?? 'none needed (any value works)'}</span>
          <span className="muted">State</span><span className={info.running ? 'ok-text' : 'muted'}>{info.running ? 'running' : 'not running'}</span>
        </div>
        {!info.lan ? <p className="muted small">Only this PC can connect. Turn on "Allow other devices on the network" in the profile to use it from a laptop or phone.</p> : null}
      </Section>

      <Tabs<Client>
        value={tab}
        onChange={setTab}
        tabs={[{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'hermes', label: 'Hermes' },{ id: 'openai', label: 'Pi, Open WebUI, others' }, { id: 'test', label: 'Test' }]}
      />

      {tab === 'claude' ? (
        <Section label="Claude Code">
          <p className="lede">Paste into a PowerShell window, then run claude there. Only that window uses Basalt; other Claude Code sessions stay on Anthropic. Basalt reads Claude Code's session header, so each conversation keeps its slot.</p>
          <Copyable text={claudePs} />
          <p className="muted small">Claude Code's system prompt and tools are tens of thousands of tokens; the first request reads them, later turns reuse them from Basalt's cache.</p>
        </Section>
      ) : null}

      {tab === 'codex' ? (
        <Section label="Codex">
          <p className="lede">
            1. Add the Basalt provider to Codex's config file, <span className="mono">%USERPROFILE%\.codex\config.toml</span> (create it if it does not exist).
            What is already in the file stays as it is.
          </p>
          <Copyable text={codexProvider} />
          <p className="lede">
            2. Save this as a profile next to it, <span className="mono">%USERPROFILE%\.codex\basalt.config.toml</span>:
          </p>
          <Copyable text={codexProfile} />
          <p className="lede">3. Start Codex with the profile. Plain <span className="mono">codex</span> keeps using OpenAI.</p>
          <Copyable text={codexRun} />
          <p className="muted small">
            Profile files need Codex 0.134 or newer; older versions take the same lines under a <span className="mono">[profiles.basalt]</span> table in
            config.toml. Codex does not know this model's name, so it may say it has no metadata for it; that is harmless.
          </p>
        </Section>
      ) : null}

      {tab === 'hermes' ? (
        <Section label="Hermes">
          <p className="lede">Add to Hermes' config.yaml (on this PC: %LOCALAPPDATA%\hermes\config.yaml), or enter the same values in <span className="mono">hermes model</span> → Custom endpoint. The model block makes Basalt the default; leave it out to pick Basalt per session.</p>
          <Copyable text={hermesYaml} />
        </Section>
      ) : null}

      {tab === 'openai' ? (
        <Section label="OpenAI-compatible clients">
          <p className="lede">Pi, Open WebUI, LibreChat, Continue and most agents take an OpenAI-compatible endpoint: the base URL, any API key, and the model name.</p>
          <Copyable text={`Base URL:  ${base}/v1\nAPI key:   ${key}\nModel:     ${info.alias}`} />
          <p className="muted small">Open WebUI: Admin settings → Connections → OpenAI API → add the base URL and key. A client in WSL or Docker reaches this PC at the host's IP, not 127.0.0.1, and needs network access on.</p>
        </Section>
      ) : null}

      {tab === 'test' ? (
        <Section label="Test request" aside={<Button disabled={!info.running} onClick={async () => setResult(await window.api.testClient())}>Send</Button>}>
          <p className="lede">Sends one short streamed chat request, as a client would, and measures time to first token and speed.</p>
          {!info.running ? <div className="note warn">Start Basalt first.</div> : null}
          {result ? (
            result.ok ? (
              <>
                <div className="kv-grid">
                  <span className="muted">First token</span><span className="mono">{result.ttftMs === null ? '–' : `${Math.round(result.ttftMs)} ms`}</span>
                  <span className="muted">Total</span><span className="mono">{Math.round(result.totalMs)} ms</span>
                  <span className="muted">Speed</span><span className="mono">{result.tokensPerSecond ? `${Math.round(result.tokensPerSecond)} tok/s` : '–'}{result.outputTokens ? ` · ${result.outputTokens} tokens` : ''}</span>
                </div>
                <pre className="notes">{result.reply}</pre>
              </>
            ) : <div className="banner err">{result.error}</div>
          ) : null}
          <Copyable text={curl} label="Copy PowerShell test" />
        </Section>
      ) : null}
    </>
  )
}
