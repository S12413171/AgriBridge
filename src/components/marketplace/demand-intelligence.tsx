'use client'

import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertCircle, RefreshCw } from 'lucide-react'
import { Card } from '@/components/ui'
import { useLanguage } from '@/contexts/LanguageContext'
import { calculateDemandBaseline, parseMarketDemandReport, type DemandBaseline, type DemandCommodity } from '@/lib/market-insights/demand'

type Period = '30' | '90' | '365'
type Granularity = 'weekly' | 'monthly'

const tooltipStyle = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--border)',
  borderRadius: '0.5rem',
  color: 'var(--foreground)',
}

function quantity(value: number, unit: string) {
  return `${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${unit}`
}

function DemandStat({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-custom border border-border bg-neutral-50 p-4 dark:bg-card-hover"><p className="text-xs font-semibold text-neutral-500">{label}</p><p className="mt-2 break-words text-xl font-extrabold text-foreground">{value}</p></div>
}

export function DemandIntelligence() {
  const { t } = useLanguage()
  const [period, setPeriod] = useState<Period>('90')
  const [granularity, setGranularity] = useState<Granularity>('weekly')
  const [report, setReport] = useState<ReturnType<typeof parseMarketDemandReport>>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [resolvedRequestKey, setResolvedRequestKey] = useState('')
  const [selectedCommodityKey, setSelectedCommodityKey] = useState('')
  const requestKey = `${period}:${retry}`

  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/market-insights/demand?period=${period}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    }).then(async response => {
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const code = payload && typeof payload === 'object' && 'code' in payload && typeof payload.code === 'string'
          ? payload.code
          : ''
        const message = code === 'migration_required'
          ? t('insights.demand.migration_required')
          : t('insights.demand.error')
        throw new Error(message)
      }
      const parsed = parseMarketDemandReport(payload)
      if (!parsed) throw new Error(t('insights.demand.invalid_response'))
      setReport(parsed)
      setSelectedCommodityKey(previous => parsed.commodities.some(row => `${row.commodity}|${row.quantity_unit}` === previous)
        ? previous
        : parsed.commodities[0] ? `${parsed.commodities[0].commodity}|${parsed.commodities[0].quantity_unit}` : '')
      setState(parsed.commodities.length ? 'ready' : 'empty')
      setResolvedRequestKey(`${period}:${retry}`)
    }).catch(reason => {
      if (controller.signal.aborted) return
      setReport(null)
      setState('error')
      setError(reason instanceof Error ? reason.message : t('insights.demand.error'))
      setResolvedRequestKey(`${period}:${retry}`)
    })
    return () => controller.abort()
  }, [period, retry, t])

  const selectedSeries = useMemo(() => {
    if (!report || !selectedCommodityKey) return []
    const [commodity, unit] = selectedCommodityKey.split('|')
    const source = granularity === 'weekly' ? report.weekly_history : report.monthly_history
    return source.filter(row => row.commodity === commodity && row.quantity_unit === unit)
      .slice()
      .sort((a, b) => a.period_start.localeCompare(b.period_start))
  }, [report, selectedCommodityKey, granularity])
  const rankings = useMemo(() => report?.commodities.slice()
    .sort((a, b) => b.ordered_quantity - a.ordered_quantity) ?? [], [report])
  const baselines = useMemo<Map<string, DemandBaseline>>(() => {
    if (!report) return new Map()
    const result = new Map<string, DemandBaseline>()
    for (const commodity of report.commodities) {
      const weeks = report.weekly_history.filter(row => row.commodity === commodity.commodity && row.quantity_unit === commodity.quantity_unit)
      result.set(`${commodity.commodity}|${commodity.quantity_unit}`, calculateDemandBaseline(weeks, report.coverage.verified_from))
    }
    return result
  }, [report])
  const visibleState = resolvedRequestKey === requestKey ? state : 'loading'

  return (
    <Card className="space-y-5 border border-border bg-card-bg p-5 shadow-xs sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest-700 dark:text-[#8FBF2E]">{t('insights.demand.title')}</p>
          <h3 className="mt-1 text-xl font-bold text-foreground">{t('insights.demand.subtitle')}</h3>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">{t('insights.demand.description')}</p>
        </div>
        <label className="shrink-0 text-xs font-semibold text-secondary-foreground">
          <span className="mb-1.5 block">{t('insights.demand.period')}</span>
          <select value={period} onChange={event => setPeriod(event.target.value as Period)} className="rounded-custom border border-border bg-card-bg px-3 py-2.5 text-sm text-foreground">
            <option value="30">{t('insights.demand.days30')}</option>
            <option value="90">{t('insights.demand.days90')}</option>
            <option value="365">{t('insights.demand.days365')}</option>
          </select>
        </label>
      </div>

      {visibleState === 'loading' && <p role="status" className="rounded-custom border border-border px-4 py-5 text-sm text-neutral-600 dark:text-neutral-400">{t('insights.demand.loading')}</p>}
      {visibleState === 'error' && (
        <div role="alert" className="flex flex-col gap-3 rounded-custom border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><p>{error}</p></div>
          <button type="button" onClick={() => setRetry(value => value + 1)} className="inline-flex shrink-0 items-center gap-2 rounded-custom border border-current px-3 py-2 text-xs font-semibold"><RefreshCw className="h-3.5 w-3.5" />{t('insights.demand.retry')}</button>
        </div>
      )}
      {visibleState === 'empty' && report && (
        <div className="rounded-custom border border-dashed border-border px-4 py-5 text-sm text-neutral-600 dark:text-neutral-400">
          <p className="font-semibold text-foreground">{t('insights.demand.empty')}</p>
          <p className="mt-1">{t('insights.demand.empty_detail')}</p>
          <CoverageNote verifiedFrom={report.coverage.verified_from} t={t} />
        </div>
      )}
      {report && visibleState === 'ready' && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <DemandStat label={t('insights.demand.eligible_orders')} value={report.coverage.eligible_order_count.toLocaleString('en-IN')} />
            <DemandStat label={t('insights.demand.completed_orders')} value={report.coverage.completed_order_count.toLocaleString('en-IN')} />
            <DemandStat label={t('insights.demand.outstanding_orders')} value={report.coverage.outstanding_order_count.toLocaleString('en-IN')} />
          </div>

          <div className="rounded-custom border border-border bg-neutral-50 p-4 text-xs leading-relaxed text-neutral-600 dark:bg-card-hover dark:text-neutral-300">
            <p className="font-semibold text-foreground">{t('insights.demand.reporting_period')}: {report.reporting_period.from_date} – {report.reporting_period.to_date}</p>
            <p className="mt-1">{t('insights.demand.coverage')}: {report.coverage.first_observed_order_date ?? t('insights.demand.none')} – {report.coverage.last_observed_order_date ?? t('insights.demand.none')}</p>
            <CoverageNote verifiedFrom={report.coverage.verified_from} t={t} />
            <p className="mt-1">{t('insights.demand.demo_limitations')}</p>
            <p className="mt-1">{t('insights.demand.product_identity_limitations')}</p>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <section className="min-w-0 rounded-custom border border-border p-4">
              <h4 className="text-sm font-bold text-foreground">{t('insights.demand.ranking')}</h4>
              <div className="mt-3 h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rankings} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                    <XAxis dataKey="commodity" tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} />
                    <YAxis tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} width={68} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(value, _name, item) => [quantity(Number(value), item.payload.quantity_unit), t('insights.demand.ordered_quantity')]} />
                    <Bar dataKey="ordered_quantity" fill="var(--chart-modal)" name={t('insights.demand.ordered_quantity')} radius={[5, 5, 0, 0]} />
                    <Bar dataKey="completed_sales_quantity" fill="var(--chart-minimum)" name={t('insights.demand.completed_sales')} radius={[5, 5, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="min-w-0 rounded-custom border border-border p-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-foreground">{t('insights.demand.history')}</h4>
                  <p className="mt-1 text-xs text-neutral-500">{t('insights.demand.history_description')}</p>
                </div>
                <div className="flex gap-2">
                  <label className="sr-only" htmlFor="demand-commodity">{t('insights.demand.commodity')}</label>
                  <select id="demand-commodity" value={selectedCommodityKey} onChange={event => setSelectedCommodityKey(event.target.value)} className="max-w-[150px] rounded-custom border border-border bg-card-bg px-2 py-2 text-xs text-foreground">
                    {report.commodities.map(row => <option key={`${row.commodity}|${row.quantity_unit}`} value={`${row.commodity}|${row.quantity_unit}`}>{row.commodity} · {row.quantity_unit}</option>)}
                  </select>
                  <div className="flex rounded-custom border border-border p-0.5" aria-label={t('insights.demand.granularity')}>
                    {(['weekly', 'monthly'] as const).map(value => <button key={value} type="button" onClick={() => setGranularity(value)} aria-pressed={granularity === value} className={`rounded px-2 py-1 text-xs ${granularity === value ? 'bg-forest-900 text-white dark:bg-[#8FBF2E] dark:text-[#080d0a]' : 'text-secondary-foreground'}`}>{t(`insights.demand.${value}`)}</button>)}
                  </div>
                </div>
              </div>
              <div className="mt-3 h-[220px] w-full">
                {selectedSeries.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={selectedSeries} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                      <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                      <XAxis dataKey="period_start" tick={{ fill: 'var(--muted-foreground)', fontSize: 10 }} />
                      <YAxis tick={{ fill: 'var(--muted-foreground)', fontSize: 10 }} width={62} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(value, name) => [quantity(Number(value), selectedSeries[0]?.quantity_unit ?? ''), name]} />
                      <Legend wrapperStyle={{ color: 'var(--foreground)', fontSize: 11 }} />
                      <Line type="monotone" dataKey="ordered_quantity" name={t('insights.demand.ordered_quantity')} stroke="var(--chart-modal)" connectNulls={false} dot={{ r: 3 }} />
                      <Line type="monotone" dataKey="completed_sales_quantity" name={t('insights.demand.completed_sales')} stroke="var(--chart-minimum)" connectNulls={false} dot={{ r: 3 }} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : <p className="pt-8 text-center text-xs text-neutral-500">{t('insights.demand.history_empty')}</p>}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">{t('insights.demand.zero_vs_missing')}</p>
            </section>
          </div>

          <section className="overflow-hidden rounded-custom border border-border">
            <div className="border-b border-border bg-neutral-50 px-4 py-3 dark:bg-card-hover">
              <h4 className="text-sm font-bold text-foreground">{t('insights.demand.supply_comparison')}</h4>
              <p className="mt-1 text-xs text-neutral-500">{t('insights.demand.ratio_definition')}</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="text-neutral-500"><tr><th className="px-4 py-3">{t('insights.demand.commodity')}</th><th className="px-4 py-3">{t('insights.demand.ordered_quantity')}</th><th className="px-4 py-3">{t('insights.demand.completed_sales')}</th><th className="px-4 py-3">{t('insights.demand.outstanding_quantity')}</th><th className="px-4 py-3">{t('insights.demand.available_supply')}</th><th className="px-4 py-3">{t('insights.demand.ratio')}</th></tr></thead>
                <tbody>{report.commodities.map(row => <CommodityRow key={`${row.commodity}|${row.quantity_unit}`} row={row} t={t} />)}</tbody>
              </table>
            </div>
          </section>

          <section className="grid gap-3 sm:grid-cols-2">
            {report.commodities.map(row => {
              const baseline = baselines.get(`${row.commodity}|${row.quantity_unit}`)
              return (
                <div key={`${row.commodity}|${row.quantity_unit}`} className="rounded-custom border border-border p-4">
                  <p className="text-sm font-bold text-foreground">{row.commodity} · {t('insights.demand.baseline')}</p>
                  {baseline?.eligible
                    ? <p className="mt-2 text-sm text-foreground">{quantity(baseline.forecastQuantity ?? 0, row.quantity_unit)} {t('insights.demand.baseline_suffix')}</p>
                    : <p className="mt-2 text-xs leading-relaxed text-neutral-500">{baseline?.reason === 'coverage_not_verified'
                      ? t('insights.demand.baseline_coverage_required')
                      : `${t('insights.demand.baseline_history_required')} (${baseline?.completeWeeks ?? 0} ${t('insights.demand.weeks')})`}</p>}
                </div>
              )
            })}
          </section>
        </>
      )}
    </Card>
  )
}

function CommodityRow({ row, t }: { row: DemandCommodity; t: (key: string) => string }) {
  return <tr className="border-t border-border text-secondary-foreground">
    <td className="px-4 py-3 font-semibold text-foreground">{row.commodity} <span className="font-normal text-neutral-500">({row.quantity_unit})</span></td>
    <td className="px-4 py-3">{quantity(row.ordered_quantity, row.quantity_unit)} · {row.order_count.toLocaleString('en-IN')} {t('insights.demand.orders')}</td>
    <td className="px-4 py-3">{quantity(row.completed_sales_quantity, row.quantity_unit)} · {row.completed_order_count.toLocaleString('en-IN')}</td>
    <td className="px-4 py-3">{quantity(row.outstanding_demand_quantity, row.quantity_unit)}</td>
    <td className="px-4 py-3">{quantity(row.available_supply_quantity, row.quantity_unit)} · {row.available_supply_count.toLocaleString('en-IN')}</td>
    <td className="px-4 py-3">{row.demand_to_supply_ratio === null ? t('insights.demand.not_comparable') : `${(row.demand_to_supply_ratio * 100).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`}</td>
  </tr>
}

function CoverageNote({ verifiedFrom, t }: { verifiedFrom: string | null; t: (key: string) => string }) {
  return verifiedFrom
    ? <p className="mt-1">{t('insights.demand.coverage_verified_from')}: {verifiedFrom}</p>
    : <p className="mt-1 font-medium">{t('insights.demand.coverage_unverified')}</p>
}
