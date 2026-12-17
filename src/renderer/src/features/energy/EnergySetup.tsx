import { useEffect, useState } from 'react'
import { CURRENCIES, currencyCodeFromSymbol, formatMoney } from '@shared/apiPricing'
import { Button, Field, formatNumber, NumberInput, Select } from '../../components/ui'
import { useApp } from '../../store'
import { CpuSensorControl } from './CpuSensorCard'

/** Energy price and currency setup: a one-time card while unconfigured, then a one-line strip with an Edit button. */
export function EnergySetup(): React.JSX.Element {
  const settings = useApp((s) => s.settings)
  const [editing, setEditing] = useState(false)
  if (!settings) return <div />
  const e = settings.energy

  if (!e.configured) {
    return (
      <div className="energy-setup">
        <h3>Set up energy costs</h3>
        <p className="muted">
          basaltctl measures what Basalt draws. With your electricity price it shows what that costs, and what the same work would have cost at API prices.
        </p>
        <PricesForm initial />
      </div>
    )
  }

  if (editing) return <PricesForm onDone={() => setEditing(false)} />

  return (
    <div className="energy-strip">
      <span>
        Electricity {formatMoney(e.pricePerKwh, e.currencyCode)} per kWh
        {e.currencyCode !== 'USD'
          ? ` · 1 USD = ${formatNumber(e.usdRate, 4)} ${e.currencyCode}${e.usdRateDate ? ` (ECB, ${e.usdRateDate})` : ''}`
          : ''}
      </span>
      <Button kind="ghost" onClick={() => setEditing(true)}>Edit</Button>
    </div>
  )
}

/** The price, currency and exchange-rate form; used for the first setup and for editing from the strip. */
function PricesForm({ initial, onDone }: { initial?: boolean; onDone?: () => void }): React.JSX.Element {
  const e = useApp((s) => s.settings)?.energy
  const [price, setPrice] = useState<number | null>(e?.pricePerKwh ?? null)
  const [code, setCode] = useState(e ? (e.configured ? e.currencyCode : currencyCodeFromSymbol(e.currency)) : 'EUR')
  const [rate, setRate] = useState<number | null>(e?.usdRate ?? null)
  const [rateDate, setRateDate] = useState<string | null>(e?.usdRateDate ?? null)
  const [rateError, setRateError] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)

  const fetchRate = async (forCode: string): Promise<void> => {
    setRateError(null)
    const res = await window.api.energyRate(forCode)
    if (res.error) setRateError(res.error)
    else {
      setRate(res.rate)
      setRateDate(res.date)
    }
  }

  // The first setup fetches today's rate rather than offer the built-in default.
  useEffect(() => {
    if (initial && code !== 'USD' && !rateDate) void fetchRate(code)
  }, [])

  const changeCode = (next: string): void => {
    setCode(next)
    if (next === 'USD') {
      setRate(1)
      setRateDate(null)
      setRateError(null)
    } else {
      setRate(null)
      setRateDate(null)
      void fetchRate(next)
    }
  }

  const save = async (): Promise<void> => {
    if (!e) return
    await window.api.updateSettings({
      energy: {
        ...e,
        pricePerKwh: price,
        currencyCode: code,
        usdRate: code === 'USD' ? 1 : rate,
        usdRateDate: code === 'USD' ? null : rateDate,
        configured: true
      }
    })
    onDone?.()
  }

  return (
    <div>
      <div className="form">
        <Field label="Electricity price" hint="Per kWh, as on your bill.">
          <NumberInput value={price} min={0} step={0.01} onChange={setPrice} />
        </Field>
        <Field label="Currency">
          <Select value={code} options={CURRENCIES.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} onChange={changeCode} />
        </Field>
        {code !== 'USD' ? (
          <Field label="Exchange rate" hint={`${code} per US dollar. API prices are in US dollars.`}>
            <div className="row">
              <NumberInput value={rate} min={0} step={0.0001} onChange={setRate} />
              <Button kind="ghost" onClick={() => void fetchRate(code)}>Get today's rate</Button>
            </div>
          </Field>
        ) : null}
      </div>
      {rateError ? <div className="note err">{rateError}</div> : null}
      <div className="row">
        <Button disabled={price === null || rate === null || rate <= 0} onClick={() => void save()}>Save</Button>
        {initial ? null : <Button kind="ghost" onClick={() => onDone?.()}>Cancel</Button>}
      </div>
      {initial ? null : (
        <>
          <div className="row">
            {confirmReset ? (
              <>
                <span className="note warn">Delete all recorded energy and token history?</span>
                <Button kind="danger" onClick={async () => {
                  await window.api.resetEnergy()
                  setConfirmReset(false)
                }}>Delete history</Button>
                <Button kind="ghost" onClick={() => setConfirmReset(false)}>Keep it</Button>
              </>
            ) : (
              <Button kind="ghost" onClick={() => setConfirmReset(true)}>Reset history</Button>
            )}
          </div>
          <CpuSensorControl />
        </>
      )}
    </div>
  )
}
