import { useEffect, useState } from 'react'
import { apiCostLocal, formatMoney, type ApiModel, type PriceCatalog } from '@shared/apiPricing'
import type { EnergySummary } from '@shared/ipc'
import { Section, Tabs, TextInput, formatNumber } from '../../components/ui'
import { useApp } from '../../store'

type PeriodTab = 'today' | 'week' | 'month' | 'all'

const TABS: { id: PeriodTab; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: '7 days' },
  { id: 'month', label: 'Month' },
  { id: 'all', label: 'All time' }
]

const TAB_INDEX: Record<PeriodTab, number> = { today: 0, week: 1, month: 2, all: 3 }

/** A price per million tokens: '$15.00', '$0.15', '$0.034'. */
const usd = (v: number): string => `$${formatNumber(v, Math.round(v * 1000) < 100 ? 3 : 2)}`

export interface CompareRow {
  id: string
  model: ApiModel | null
  cost: number | null
  saved: number | null
}

/** One row per id in order; model null (cost and saved null) when the id is not in the catalog. cost = apiCostLocal(period, model, usdRate); saved = cost - period.cost. */
export function compareRows(ids: readonly string[], models: readonly ApiModel[], period: { promptTokens: number; cachedTokens: number; outputTokens: number; cost: number }, usdRate: number): CompareRow[] {
  return ids.map((id) => {
    const model = models.find((m) => m.id === id) ?? null
    if (!model) return { id, model: null, cost: null, saved: null }
    const cost = apiCostLocal(period, model, usdRate)
    return { id, model, cost, saved: cost - period.cost }
  })
}

/** Models whose name or id contains the query (case-insensitive, trimmed), excluding ids in `exclude`; at most `limit`, in catalog order; [] for a query under 2 characters. */
export function searchModels(models: readonly ApiModel[], query: string, exclude: readonly string[], limit = 8): ApiModel[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const out: ApiModel[] = []
  for (const m of models) {
    if (exclude.includes(m.id)) continue
    if (m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)) out.push(m)
    if (out.length >= limit) break
  }
  return out
}

/** What the same tokens would have cost at other APIs' prices, next to this PC's electricity bill. */
export function ApiComparison({ summary }: { summary: EnergySummary }): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const energy = settings?.energy
  const [tab, setTab] = useState<PeriodTab>('all')
  const [catalog, setCatalog] = useState<PriceCatalog | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    let live = true
    window.api.energyPrices(false).then((c) => {
      if (live) setCatalog(c)
    })
    return () => {
      live = false
    }
  }, [])

  const period = summary.periods[TAB_INDEX[tab]]
  if (!energy || !period) return <div />
  const rows = compareRows(energy.compareModels, catalog?.models ?? [], period, energy.usdRate)
  const save = (next: string[]): Promise<unknown> => window.api.updateSettings({ energy: { ...energy, compareModels: next } })
  const hasTokens = period.promptTokens + period.cachedTokens + period.outputTokens > 0
  const results = query.trim().length >= 2 ? searchModels(catalog?.models ?? [], query, energy.compareModels) : []

  return (
    <Section label="This work at API prices" aside={<Tabs value={tab} tabs={TABS} onChange={setTab} />}>
      {hasTokens ? (
        <table className="table api-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Input /M</th>
              <th>Cached /M</th>
              <th>Output /M</th>
              <th>Would have cost</th>
              <th>Saved</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>This PC (electricity)</td>
              <td>–</td>
              <td>–</td>
              <td>–</td>
              <td>{formatMoney(period.cost, summary.currency)}</td>
              <td>–</td>
              <td />
            </tr>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  {row.model ? (
                    <>
                      {row.model.name}
                      {row.model.openWeights ? <span className="badge-open">open weights</span> : null}
                    </>
                  ) : (
                    `${row.id} · not in OpenRouter's list`
                  )}
                </td>
                {row.model ? (
                  <>
                    <td>{usd(row.model.inPerM)}</td>
                    <td>{row.model.cacheReadPerM === null ? '–' : usd(row.model.cacheReadPerM)}</td>
                    <td>{usd(row.model.outPerM)}</td>
                    <td>{formatMoney(row.cost as number, summary.currency)}</td>
                    <td className={(row.saved as number) < 0 ? 'saved-neg' : undefined}>{formatMoney(row.saved as number, summary.currency)}</td>
                  </>
                ) : (
                  <>
                    <td />
                    <td />
                    <td />
                    <td />
                    <td />
                  </>
                )}
                <td>
                  <button className="btn ghost small" aria-label="Remove" onClick={() => save(energy.compareModels.filter((id) => id !== row.id))}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="empty">No tokens in this period yet.</div>
      )}

      <div className="api-add">
        <TextInput value={query} onChange={setQuery} placeholder="Add a model to compare, e.g. Claude, GPT, Llama…" />
        {results.length > 0 ? (
          <div className="api-results">
            {results.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  save([...energy.compareModels, m.id])
                  setQuery('')
                }}
              >
                {m.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {catalog?.error ? <div className="note warn">Could not get prices: {catalog.error}</div> : null}

      <p className="muted small">
        {`Prices from OpenRouter in US dollars${catalog?.fetchedAt ? `, as of ${new Date(catalog.fetchedAt).toLocaleDateString('en-GB')}` : ''}`} ·{' '}
        <button className="link" onClick={() => window.api.energyPrices(true).then(setCatalog)}>
          Refresh
        </button>
      </p>
      <p className="muted small">
        Every API is charged the same tokens: new prompt tokens at its input price, cached ones at its cache price where it has one. APIs write different amounts for the same task and some charge more for long prompts; both are left out, so the savings shown are on the low side.
        {!period.cacheComplete ? ' Part of this period was recorded before cached tokens were counted; those prompt tokens are priced as new.' : ''}
      </p>
    </Section>
  )
}
