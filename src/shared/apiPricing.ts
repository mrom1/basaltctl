export interface ApiModel {
  id: string // OpenRouter id, e.g. 'anthropic/claude-sonnet-5.5'
  name: string // e.g. 'Anthropic: Claude Sonnet 5.5'
  /** USD per million tokens. */
  inPerM: number
  outPerM: number
  /** USD per million cached input tokens; null when the API has no prompt caching price. */
  cacheReadPerM: number | null
  openWeights: boolean // OpenRouter is_open_weight === true
}

export interface PriceCatalog {
  /** Epoch ms of the fetch the models come from; null when never fetched. */
  fetchedAt: number | null
  models: ApiModel[]
  /** Why the last fetch failed; null when it worked. The cached models stay. */
  error: string | null
}

export interface TokenCounts {
  promptTokens: number
  cachedTokens: number
  outputTokens: number
}

/**
 * What the tokens would have cost at the model's prices, in local currency. New prompt tokens
 * (prompt - cached, never below 0; cached clamped to prompt) at inPerM, cached at cacheReadPerM
 * (inPerM when null), output at outPerM; USD * usdRate.
 */
export function apiCostLocal(t: TokenCounts, m: ApiModel, usdRate: number): number {
  const cached = Math.min(t.cachedTokens, t.promptTokens)
  const fresh = Math.max(t.promptTokens - cached, 0)
  const cacheRate = m.cacheReadPerM ?? m.inPerM
  const usd = (fresh * m.inPerM + cached * cacheRate + t.outputTokens * m.outPerM) / 1e6
  return usd * usdRate
}

/**
 * Parses the JSON of GET https://openrouter.ai/api/v1/models. Per-million = Number(str) * 1e6.
 * Skips entries whose prompt or completion price is missing, not finite, or negative (OpenRouter
 * uses '-1' for variable pricing), and ids containing ':' (variants such as ':batch', ':free',
 * ':tee'). Returns models sorted by name.
 */
export function parseOpenRouterModels(json: unknown): ApiModel[] {
  const data = (json as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error('Unexpected answer from OpenRouter')
  const models: ApiModel[] = []
  for (const entry of data) {
    const e = entry as {
      id?: unknown
      name?: unknown
      is_open_weight?: unknown
      pricing?: { prompt?: unknown; completion?: unknown; input_cache_read?: unknown }
    }
    if (typeof e.id !== 'string' || e.id.includes(':')) continue
    const prompt = Number(e.pricing?.prompt)
    const completion = Number(e.pricing?.completion)
    if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt < 0 || completion < 0) continue
    const cacheRead = Number(e.pricing?.input_cache_read)
    models.push({
      id: e.id,
      name: typeof e.name === 'string' ? e.name : e.id,
      inPerM: prompt * 1e6,
      outPerM: completion * 1e6,
      cacheReadPerM: Number.isFinite(cacheRead) && cacheRead >= 0 ? cacheRead * 1e6 : null,
      openWeights: e.is_open_weight === true
    })
  }
  return models.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export const DEFAULT_COMPARE_MODELS = [
  'qwen/qwen4-35b-a3b',
  'anthropic/claude-opus-5.5',
  'anthropic/claude-sonnet-5.5',
  'anthropic/claude-haiku-5.5',
  'openai/gpt-6.3-astra',
  'openai/gpt-6.2-sol',
  'google/gemini-4-carbon',
  'deepseek/deepseek-v4.1-flash-1214'
] as const

/** Currencies offered in the picker: code and display name, in this order. */
export const CURRENCIES: readonly { code: string; name: string }[] = [
  { code: 'EUR', name: 'Euro' },
  { code: 'USD', name: 'US dollar' },
  { code: 'GBP', name: 'British pound' },
  { code: 'CHF', name: 'Swiss franc' },
  { code: 'SEK', name: 'Swedish krona' },
  { code: 'NOK', name: 'Norwegian krone' },
  { code: 'DKK', name: 'Danish krone' },
  { code: 'PLN', name: 'Polish zloty' },
  { code: 'CZK', name: 'Czech koruna' },
  { code: 'HUF', name: 'Hungarian forint' },
  { code: 'CAD', name: 'Canadian dollar' },
  { code: 'AUD', name: 'Australian dollar' },
  { code: 'NZD', name: 'New Zealand dollar' },
  { code: 'JPY', name: 'Japanese yen' },
  { code: 'CNY', name: 'Chinese yuan' },
  { code: 'INR', name: 'Indian rupee' },
  { code: 'BRL', name: 'Brazilian real' },
  { code: 'ZAR', name: 'South African rand' }
]

/** The old free-text symbol to a code: '€'->'EUR', '$'->'USD', '£'->'GBP', 'kr'->'SEK', a 3-letter code in CURRENCIES -> itself (case-insensitive, trimmed); anything else -> 'EUR'. */
export function currencyCodeFromSymbol(symbol: string): string {
  const s = symbol.trim()
  if (s === '€') return 'EUR'
  if (s === '$') return 'USD'
  if (s === '£') return 'GBP'
  if (s === 'kr') return 'SEK'
  const upper = s.toUpperCase()
  if (upper.length === 3 && CURRENCIES.some((c) => c.code === upper)) return upper
  return 'EUR'
}

/**
 * Money in the given ISO code via Intl.NumberFormat('en-GB', { style: 'currency', currency: code }); 2 fraction digits
 * when the absolute value is below 10, else 0. A code Intl does not know shows as the number and the code.
 */
export function formatMoney(value: number, code: string): string {
  const fractionDigits = Math.abs(value) < 10 ? 2 : 0
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: code, minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value)
  } catch {
    return `${value.toFixed(fractionDigits)} ${code}`
  }
}