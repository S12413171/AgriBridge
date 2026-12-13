'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card } from '@/components/ui'
import {
  canRequestPriceForecast,
  isHistoricalResearchRestricted,
  localizedHistoricalUnavailableMessage,
  parseMarketPriceListing,
  resolveMarketSelection,
  selectedMarketObservations,
  marketHistoryRange,
  selectMarketHistory,
  type MarketObservation,
  type MarketPriceListing,
  type MarketPriceLoadState,
} from '@/lib/market-prices/client-data'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CalendarDays, Database, RefreshCw, TrendingUp } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'

type Forecast = {
  status: string
  unavailable_reason?: string | null
  forecast_origin: string
  target_date: string
  horizon_days: number
  current_observed_price: number | null
  predicted_price: number | null
  price_unit_status: string
  method: string
  model_name?: string | null
  model_version?: string | null
  is_current_forecast: boolean
  data_coverage: Record<string, unknown>
  evaluation?: Record<string, number> | null
}

type ReplaySeries = {
  district: string
  market_key: string
  first_date: string
  last_date: string
  observation_count: number
}

const forecastSupported = ['Tomato', 'Onion', 'Potato']
const supportedCommodities = ['Tomato', 'Onion', 'Potato', 'Brinjal', 'Capsicum', 'Bitter Gourd', 'Pointed Gourd', 'Carrot', 'Cabbage', 'Cauliflower']
const chartAxisStyle = { fill: 'var(--muted-foreground)', fontSize: 11 }
const chartAxisLineStyle = { stroke: 'var(--secondary-foreground)' }
const chartLegendStyle = { color: 'var(--foreground)', fontSize: '12px' }
const chartSeriesColors = {
  modal: 'var(--chart-modal)',
  minimum: 'var(--chart-minimum)',
  maximum: 'var(--chart-maximum)',
}
const chartTooltipStyle = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--border)',
  borderRadius: '0.5rem',
  color: 'var(--foreground)',
  fontSize: '12px',
}

const formatDate = (value: string) => {
  const date = new Date(`${value}T00:00:00`)
  const locale = typeof document !== 'undefined'
    ? (document.documentElement.lang === 'hi' ? 'hi-IN' : document.documentElement.lang === 'mr' ? 'mr-IN' : 'en-IN')
    : 'en-IN'
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', year: 'numeric' }).format(date)
}

const formatUpdated = (value: string | null) => {
  if (!value) return 'Not reported'
  const date = new Date(value)
  const locale = typeof document !== 'undefined'
    ? (document.documentElement.lang === 'hi' ? 'hi-IN' : document.documentElement.lang === 'mr' ? 'mr-IN' : 'en-IN')
    : 'en-IN'
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

export function MarketPriceIntelligence() {
  const { t } = useLanguage()
  const [listing, setListing] = useState<MarketPriceListing | null>(null)
  const [commodity, setCommodity] = useState('Tomato')
  const [district, setDistrict] = useState('')
  const [marketKey, setMarketKey] = useState('')
  const [history, setHistory] = useState<MarketObservation[]>([])
  const [historyState, setHistoryState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [historyError, setHistoryError] = useState('')
  const [historyIdentity, setHistoryIdentity] = useState('')
  const [historyRetry, setHistoryRetry] = useState(0)
  const [method, setMethod] = useState('persistence')
  const [replay, setReplay] = useState(false)
  const [origin, setOrigin] = useState('')
  const [replayDates, setReplayDates] = useState<string[]>([])
  const [replayState, setReplayState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [replayError, setReplayError] = useState('')
  const [replayRetry, setReplayRetry] = useState(0)
  const [replaySeries, setReplaySeries] = useState<ReplaySeries[]>([])
  const [replayDistrict, setReplayDistrict] = useState('')
  const [replayMarketKey, setReplayMarketKey] = useState('')
  const [replayHistory, setReplayHistory] = useState<MarketObservation[]>([])
  const [forecasts, setForecasts] = useState<Forecast[]>([])
  const [loadState, setLoadState] = useState<MarketPriceLoadState>('loading')
  const [forecastLoading, setForecastLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [forecastError, setForecastError] = useState('')
  const [reloadSequence, setReloadSequence] = useState(0)
  const [researchHistory, setResearchHistory] = useState<MarketObservation[]>([])
  const [researchHistoryState, setResearchHistoryState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [researchHistoryError, setResearchHistoryError] = useState('')
  const [researchSeries, setResearchSeries] = useState<ReplaySeries[]>([])
  const [researchSeriesCommodity, setResearchSeriesCommodity] = useState('')
  const [researchSeriesState, setResearchSeriesState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [researchSeriesError, setResearchSeriesError] = useState('')
  const [researchDistrict, setResearchDistrict] = useState('')
  const [researchMarketKey, setResearchMarketKey] = useState('')
  const [researchControlsAvailable, setResearchControlsAvailable] = useState(false)
  const [historyRange, setHistoryRange] = useState<'7' | '30' | '90' | '365'>('365')
  const [replaySeriesState, setReplaySeriesState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [replaySeriesError, setReplaySeriesError] = useState('')
  const [replayHistoryError, setReplayHistoryError] = useState('')
  const [researchAccessRestricted, setResearchAccessRestricted] = useState(false)

  const markResearchAccessRestricted = useCallback((message: string) => {
    setResearchAccessRestricted(true)
    setResearchControlsAvailable(false)
    setReplay(false)
    setMethod('persistence')
    setForecasts([])
    setReplaySeries([])
    setReplaySeriesError(message)
    setReplaySeriesState('error')
    setReplayDates([])
    setReplayError(message)
    setReplayState('error')
    setReplayDistrict('')
    setReplayMarketKey('')
    setOrigin('')
    setReplayHistory([])
    setReplayHistoryError('')
    setResearchSeries([])
    setResearchSeriesCommodity('')
    setResearchSeriesError(message)
    setResearchSeriesState('error')
    setResearchHistory([])
    setResearchHistoryError(message)
    setResearchHistoryState('error')
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setLoadState('loading')
      setLoadError('')
      return fetch('/api/market-prices?mode=series&limit=500', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
    }).then(response => response?.status === 429 ? response : response)
      .then(async response => {
        if (!response) return
        if (response.status === 429) {
          setLoadError(`${t('insights.price.rate_limited')} ${response.headers.get('Retry-After') ?? '60'} ${t('insights.price.seconds')}`)
          setLoadState('rate-limited')
          return
        }
        if (!response.ok) throw new Error(`api-error:${response.status}`)
        const parsed = parseMarketPriceListing(await response.json())
        if (!parsed) throw new Error('invalid-response')
        setListing(parsed)
        setLoadState(parsed.observations.length ? 'ready' : 'empty')
      })
      .catch(error => {
        if (controller.signal.aborted) return
        setListing(null)
        setLoadError(error instanceof Error && error.message.startsWith('api-error:')
          ? `Market observations could not be loaded (HTTP ${error.message.slice(10)}).`
          : t('insights.price.market_observation_error'))
        setLoadState('error')
      })
    return () => controller.abort()
  }, [reloadSequence, t])

  const selection = useMemo(() => resolveMarketSelection(listing, commodity, district, marketKey), [listing, commodity, district, marketKey])
  const { districts, district: activeDistrict, markets, marketKey: activeMarketKey } = selection
  const selected = useMemo(() => selectedMarketObservations(listing, commodity, activeDistrict, activeMarketKey), [listing, commodity, activeDistrict, activeMarketKey])
  const latest = selected[0]
  const currentSeriesIdentity = `${commodity}|${activeDistrict}|${activeMarketKey}`
  const activeResearchSeries = useMemo(
    () => researchSeriesCommodity === commodity ? researchSeries : [],
    [researchSeries, researchSeriesCommodity, commodity],
  )
  const selectedResearchSeries = useMemo(
    () => activeResearchSeries.find(series => series.district === researchDistrict && series.market_key === researchMarketKey),
    [activeResearchSeries, researchDistrict, researchMarketKey],
  )
  const researchDateRange = useMemo(
    () => selectedResearchSeries ? marketHistoryRange(selectedResearchSeries.last_date, Number(historyRange) as 7 | 30 | 90 | 365) : null,
    [selectedResearchSeries, historyRange],
  )

  useEffect(() => {
    if (!activeDistrict || !activeMarketKey || !latest) return
    const controller = new AbortController()
    const identity = currentSeriesIdentity
    const days = Number(historyRange) as 7 | 30 | 90 | 365
    const dateRange = marketHistoryRange(latest.reporting_date, days)
    if (!dateRange) return
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setHistoryState('loading')
      setHistoryError('')
      return fetch(`/api/market-prices?${new URLSearchParams({
        mode: 'history',
        limit: '365',
        commodity,
        district: activeDistrict,
        market: activeMarketKey,
        from: dateRange.from,
        to: dateRange.to,
      })}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
    }).then(async response => {
      if (!response) return
      if (!response.ok) throw new Error(t('insights.price.history_error'))
      const parsed = parseMarketPriceListing(await response.json())
      if (!parsed) throw new Error('Historical observations response could not be read.')
      const rows = selectMarketHistory(parsed.observations, latest, dateRange.from, dateRange.to)
      setHistory(rows)
      setHistoryIdentity(identity)
      setHistoryState(rows.length ? 'ready' : 'empty')
    }).catch(error => {
      if (controller.signal.aborted) return
      setHistory([])
      setHistoryIdentity(identity)
      setHistoryError(error instanceof Error ? error.message : t('insights.price.history_error'))
      setHistoryState('error')
    })
    return () => controller.abort()
  }, [commodity, activeDistrict, activeMarketKey, historyRetry, historyRange, currentSeriesIdentity, latest, t])

  useEffect(() => {
    if (researchAccessRestricted || !forecastSupported.includes(commodity)) return
    const controller = new AbortController()
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setResearchControlsAvailable(false)
      setReplay(false)
      setMethod('persistence')
      setForecasts([])
      setResearchSeries([])
      setResearchHistory([])
      setResearchSeriesState('loading')
      setResearchSeriesError('')
      return fetch(`/api/market-prices/historical?${new URLSearchParams({ mode: 'series', commodity })}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      })
    }).then(async response => {
      if (!response) return
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        if (isHistoricalResearchRestricted(response.status, error)) {
          const message = localizedHistoricalUnavailableMessage(response.status, error, t)
          markResearchAccessRestricted(message)
          return
        }
        throw new Error(localizedHistoricalUnavailableMessage(response.status, error, t))
      }
      const data: { series?: unknown } = await response.json()
      if (!Array.isArray(data.series)) throw new Error('Historical research series response could not be read.')
      const series = data.series.filter((row): row is ReplaySeries => !!row && typeof row === 'object'
        && typeof row.district === 'string' && typeof row.market_key === 'string'
        && typeof row.first_date === 'string' && typeof row.last_date === 'string'
        && typeof row.observation_count === 'number')
      setResearchSeries(series)
      setResearchSeriesCommodity(commodity)
      setResearchSeriesState(series.length ? 'ready' : 'empty')
      setResearchControlsAvailable(series.length > 0)
      setResearchDistrict(series[0]?.district ?? '')
      setResearchMarketKey(series[0]?.market_key ?? '')
    }).catch(error => {
      if (!controller.signal.aborted) {
        setResearchControlsAvailable(false)
        setResearchSeries([])
        setResearchSeriesCommodity(commodity)
        setResearchSeriesError(error instanceof Error ? error.message : t('insights.price.research_unavailable'))
        setResearchSeriesState('error')
      }
    })
    return () => controller.abort()
  }, [commodity, researchAccessRestricted, markResearchAccessRestricted, t])

  useEffect(() => {
    if (researchAccessRestricted || !forecastSupported.includes(commodity)
      || researchSeriesCommodity !== commodity || researchSeriesState !== 'ready' || !selectedResearchSeries) return
    const controller = new AbortController()
    const dateRange = researchDateRange
    if (!dateRange) return
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setResearchHistoryState('loading')
      setResearchHistoryError('')
      return fetch(`/api/market-prices/historical?${new URLSearchParams({
        mode: 'observations',
        commodity,
        district: selectedResearchSeries.district,
        market: selectedResearchSeries.market_key,
        from: dateRange.from,
        to: dateRange.to,
        limit: '365',
      })}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
    }).then(async response => {
      if (!response) return
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        if (isHistoricalResearchRestricted(response.status, error)) {
          const message = localizedHistoricalUnavailableMessage(response.status, error, t)
          markResearchAccessRestricted(message)
          return
        }
        throw new Error(localizedHistoricalUnavailableMessage(response.status, error, t))
      }
      const data: { observations?: unknown } = await response.json()
      if (!Array.isArray(data.observations)) throw new Error('Research history response could not be read.')
      const rows = data.observations.map((row: Record<string, unknown>) => ({
        id: `${row.commodity}:${row.district}:${row.market_key}:${row.reporting_date}`,
        source: 'historical_research',
        district: String(row.district),
        market: '',
        market_key: String(row.market_key),
        commodity: String(row.commodity),
        variety: null,
        grade: null,
        reporting_date: String(row.reporting_date),
        min_price: Number.NaN,
        max_price: Number.NaN,
        modal_price: Number(row.modal_price),
        price_unit: 'historical_source_unit_unverified',
        last_synchronized_at: '',
      })) as MarketObservation[]
      setResearchHistory(rows)
      setResearchHistoryState(rows.length ? 'ready' : 'empty')
    }).catch(error => {
      if (!controller.signal.aborted) {
        setResearchHistoryError(error instanceof Error ? error.message : t('insights.price.research_unavailable'))
        setResearchHistoryState('error')
      }
    })
    return () => controller.abort()
  }, [commodity, researchDateRange, selectedResearchSeries, researchSeriesCommodity, researchSeriesState, researchAccessRestricted, markResearchAccessRestricted, t])

  useEffect(() => {
    if (researchAccessRestricted || !replay || !forecastSupported.includes(commodity)) return
    const controller = new AbortController()
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setReplaySeriesState('loading')
      setReplaySeriesError('')
      return fetch(`/api/market-prices/historical?${new URLSearchParams({ mode: 'series', commodity })}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      })
    }).then(async response => {
      if (!response) return
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        if (isHistoricalResearchRestricted(response.status, error)) {
          markResearchAccessRestricted(localizedHistoricalUnavailableMessage(response.status, error, t))
          return
        }
        throw new Error(localizedHistoricalUnavailableMessage(response.status, error, t))
      }
      const data = await response.json()
      if (!Array.isArray(data.series)) throw new Error('Historical replay series response could not be read.')
      const valid = data.series as ReplaySeries[]
      setReplaySeries(valid)
      setReplaySeriesState(valid.length ? 'ready' : 'empty')
      setReplayDistrict(previous => valid.some(series => series.district === previous) ? previous : valid[0]?.district ?? '')
      setReplayMarketKey(previous => valid.some(series => series.market_key === previous) ? previous : valid.find(series => series.district === (valid[0]?.district ?? ''))?.market_key ?? '')
    }).catch(error => {
      if (!controller.signal.aborted) {
        setReplaySeries([])
        setReplaySeriesError(error instanceof Error ? error.message : 'Historical replay series are unavailable.')
        setReplaySeriesState('error')
      }
    })
    return () => controller.abort()
  }, [replay, commodity, replayRetry, researchAccessRestricted, markResearchAccessRestricted, t])

  useEffect(() => {
    if (researchAccessRestricted || !replay || !replayDistrict || !replayMarketKey || !forecastSupported.includes(commodity)) return
    const controller = new AbortController()
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setReplayState('loading')
      setReplayError('')
      return fetch(`/api/market-prices/forecast?${new URLSearchParams({ commodity, district: replayDistrict, market_key: replayMarketKey })}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
    }).then(async response => {
      if (!response) return
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        if (isHistoricalResearchRestricted(response.status, error)) {
          markResearchAccessRestricted(localizedHistoricalUnavailableMessage(response.status, error, t))
          return
        }
        throw new Error(localizedHistoricalUnavailableMessage(response.status, error, t))
      }
      const data = await response.json()
      if (!Array.isArray(data.dates) || !data.dates.every((item: unknown) => typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item))) throw new Error('Historical replay options response could not be read.')
      setReplayDates(data.dates)
      setOrigin(data.dates.at(-1) ?? '')
      setReplayState(data.dates.length ? 'ready' : 'empty')
    }).catch(error => {
      if (controller.signal.aborted) return
      setReplayDates([])
      setOrigin('')
      setReplayError(error instanceof Error ? error.message : 'Historical replay options are unavailable.')
      setReplayState('error')
    })
    return () => controller.abort()
  }, [replay, commodity, replayDistrict, replayMarketKey, replayRetry, researchAccessRestricted, markResearchAccessRestricted, t])

  useEffect(() => {
    if (researchAccessRestricted || !replay || !replayDistrict || !replayMarketKey) return
    const controller = new AbortController()
    const from = new Date(`${origin}T00:00:00.000Z`)
    const to = new Date(from)
    if (!origin || !Number.isFinite(from.getTime())) return
    from.setUTCDate(from.getUTCDate() - 89)
    to.setUTCDate(to.getUTCDate() + 7)
    void fetch(`/api/market-prices/historical?${new URLSearchParams({
      mode: 'observations',
      commodity,
      district: replayDistrict,
      market: replayMarketKey,
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      limit: '365',
    })}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then(async response => {
        if (!response.ok) {
          const error = await response.json().catch(() => null)
          if (isHistoricalResearchRestricted(response.status, error)) {
            markResearchAccessRestricted(localizedHistoricalUnavailableMessage(response.status, error, t))
            return
          }
          throw new Error(localizedHistoricalUnavailableMessage(response.status, error, t))
        }
        const data = await response.json()
        if (!Array.isArray(data.observations)) throw new Error('Invalid replay history')
        setReplayHistory(data.observations.map((row: Record<string, unknown>) => ({
          id: `${row.commodity}:${row.district}:${row.market_key}:${row.reporting_date}`,
          source: 'historical_research',
          district: String(row.district),
          market: '',
          market_key: String(row.market_key),
          commodity: String(row.commodity),
          variety: null,
          grade: null,
          reporting_date: String(row.reporting_date),
          min_price: Number.NaN,
          max_price: Number.NaN,
          modal_price: Number(row.modal_price),
          price_unit: 'historical_source_unit_unverified',
          last_synchronized_at: '',
        })) as MarketObservation[])
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setReplayHistory([])
          setReplayHistoryError(error instanceof Error ? error.message : 'Replay history is unavailable.')
        }
      })
    return () => controller.abort()
  }, [replay, commodity, replayDistrict, replayMarketKey, origin, researchAccessRestricted, markResearchAccessRestricted, t])

  async function runForecast() {
    setForecastLoading(true)
    setForecastError('')
    setForecasts([])
    const results: Forecast[] = []
    try {
      for (const requestedHorizon of replay ? [1, 3, 7] : [1, 3, 7]) {
        const requestIdentity = replay
          ? `replay|${commodity}|${replayDistrict}|${replayMarketKey}|${origin}`
          : `${commodity}|${activeDistrict}|${activeMarketKey}`
        let response: Response
        let data: Record<string, unknown>
        try {
          response = await fetch('/api/market-prices/forecast', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: replay ? 'historical_replay' : 'current',
              commodity,
              district: replay ? replayDistrict : activeDistrict,
              market_key: replay ? replayMarketKey : activeMarketKey,
              method,
              horizon_days: requestedHorizon,
              ...(replay ? { forecast_origin: origin } : {}),
            }),
          })
          data = await response.json()
        } catch {
          setForecastError(t('insights.price.forecast_error'))
          continue
        }
        if (isHistoricalResearchRestricted(response.status, data)) {
          const message = localizedHistoricalUnavailableMessage(response.status, data, t)
          markResearchAccessRestricted(message)
          setForecastError(message)
          break
        }
        if (requestIdentity !== (replay
          ? `replay|${commodity}|${replayDistrict}|${replayMarketKey}|${origin}`
          : `${commodity}|${activeDistrict}|${activeMarketKey}`)) return
        if (!response.ok) {
          results.push({
            status: 'unavailable',
            unavailable_reason: typeof data.error === 'string' ? data.error : t('insights.price.forecast_unavailable'),
            forecast_origin: replay ? origin : latest?.reporting_date ?? '',
            target_date: replay ? '' : '',
            horizon_days: requestedHorizon,
            current_observed_price: latest?.modal_price ?? null,
            predicted_price: null,
            price_unit_status: 'unverified',
            method,
            is_current_forecast: !replay,
            data_coverage: {},
          })
          continue
        }
        results.push(data as unknown as Forecast)
      }
      setForecasts(results)
    } catch {
      setForecastError(t('insights.price.forecast_error'))
    } finally {
      setForecastLoading(false)
    }
  }

  const comparisonRows = useMemo(() => {
    if (!latest || !listing) return []
    return markets.map(market => {
      const comparable = listing.observations
        .filter(row => row.commodity === commodity && row.district === activeDistrict && row.market_key === market.key && row.reporting_date === latest.reporting_date)
        .sort((a, b) => a.modal_price - b.modal_price)[0]
      return {
        market: market.name,
        modal: comparable?.modal_price ?? 0,
        variety: comparable?.variety,
        grade: comparable?.grade,
        available: Boolean(comparable),
      }
    }).filter(row => row.available)
  }, [latest, listing, markets, commodity, activeDistrict])

  const range = latest ? { min: latest.min_price, max: latest.max_price, modal: latest.modal_price } : null
  const rangeSpan = range ? range.max - range.min : 0
  const modalPosition = range && rangeSpan > 0 ? ((range.modal - range.min) / rangeSpan) * 100 : 50

  return (
    <div className="space-y-6">
      <Card className="border border-border bg-card-bg p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col gap-3 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest-700 dark:text-[#8FBF2E]">{t('insights.price.market_intelligence')}</p>
            <h3 className="text-2xl font-extrabold tracking-tight text-foreground">{t('insights.price.government_observations_title')}</h3>
            <p className="text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">{t('insights.price.selection_help')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-neutral-50 px-3 py-1.5 dark:bg-card-hover"><Database className="h-3.5 w-3.5" />AGMARKNET · {t('insights.price.government_data')}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-neutral-50 px-3 py-1.5 dark:bg-card-hover"><RefreshCw className="h-3.5 w-3.5" />{t('insights.price.last_updated')}: {formatUpdated(listing?.last_synchronized_at ?? null)}</span>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
          <MarketSelect label={t('insights.commodity')} value={commodity} onChange={value => { setCommodity(value); setDistrict(''); setMarketKey(''); setForecasts([]); setForecastError('') }}>
            {[...new Set([...(listing?.commodities ?? []), ...supportedCommodities])].sort().map(value => <option key={value} value={value}>{value}</option>)}
          </MarketSelect>
          <MarketSelect label={t('insights.district')} value={activeDistrict} onChange={value => { setDistrict(value); setMarketKey(''); setForecasts([]); setForecastError('') }}>
            <option value="">{t('insights.price.select_district')}</option>{districts.map(value => <option key={value}>{value}</option>)}
          </MarketSelect>
          <MarketSelect label={t('insights.market')} value={activeMarketKey} onChange={value => { setMarketKey(value); setForecasts([]); setForecastError('') }}>
            <option value="">{t('insights.price.select_market')}</option>{markets.map(value => <option key={value.key} value={value.key}>{value.name}</option>)}
          </MarketSelect>
        </div>

        {loadState === 'loading' ? <LoadState>{t('insights.price.loading_observations')}</LoadState>
          : loadState === 'error' || loadState === 'rate-limited' ? <div role="alert" className="mt-5 rounded-custom border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"><p>{loadError}</p><button onClick={() => setReloadSequence(value => value + 1)} className="mt-3 inline-flex items-center gap-2 rounded-custom border border-current px-3 py-1.5 text-xs font-semibold"><RefreshCw className="h-3.5 w-3.5" />{t('insights.price.retry')}</button></div>
          : loadState === 'empty' ? <LoadState>{t('insights.price.no_observations_stored')}</LoadState>
          : !latest ? <LoadState>{t('insights.price.no_selection_match')}</LoadState> : (
            <>
              <div className="mt-5 grid gap-3 lg:grid-cols-[1.25fr_repeat(3,minmax(0,.55fr))]">
                <div className="rounded-custom border border-emerald-900/15 bg-emerald-50/70 p-4 dark:border-emerald-800/40 dark:bg-emerald-950/20">
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">{t('insights.modal_price')}</p>
                  <p className="mt-2 text-4xl font-extrabold tracking-tight text-forest-950 dark:text-emerald-200">{latest.modal_price.toLocaleString('en-IN')}</p>
                  <p className="mt-1 text-xs text-neutral-500">{t('insights.price.source_unit')}: {latest.price_unit === 'unverified' ? t('insights.price.unverified') : latest.price_unit}</p>
                </div>
                <Stat label={t('insights.minimum')} value={latest.min_price} />
                <Stat label={t('insights.maximum')} value={latest.max_price} />
                <Stat label={t('insights.reporting_date')} value={formatDate(latest.reporting_date)} />
              </div>

              {range && (
                <div className="mt-4 rounded-custom border border-border p-4">
                  <div className="mb-3 flex items-center justify-between gap-3 text-xs">
                    <span className="font-semibold text-secondary-foreground">{t('insights.price.reported_range')}</span>
                    <span className="text-neutral-500">{latest.freshness ? `${latest.freshness === 'recent_report' ? t('insights.price.recent_report') : latest.freshness === 'older_report' ? t('insights.price.older_report') : latest.freshness} · ${latest.age_days ?? 0} ${t('insights.price.days_old')}` : t('insights.price.freshness_unreported')}</span>
                  </div>
                  <div className="relative h-3 rounded-full bg-gradient-to-r from-emerald-100 via-emerald-300 to-emerald-600 dark:from-emerald-950 dark:via-emerald-700 dark:to-emerald-400">
                    {rangeSpan > 0 && <div className="absolute top-1/2 h-5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-forest-950 shadow-md dark:bg-white" style={{ left: `${Math.min(100, Math.max(0, modalPosition))}%` }} />}
                  </div>
                  <div className="mt-2 flex justify-between text-[11px] text-neutral-500">
                    <span>Min {range.min.toLocaleString('en-IN')}</span><span>Modal {range.modal.toLocaleString('en-IN')}</span><span>Max {range.max.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              )}

              <details className="mt-4 rounded-custom border border-border px-4 py-3 text-xs text-neutral-500">
                <summary className="cursor-pointer font-semibold text-secondary-foreground">{t('insights.price.source_coverage_details')}</summary>
                <div className="mt-3 grid gap-1 sm:grid-cols-2">
                  <p>{t('insights.price.source_label')}: AGMARKNET via data.gov.in</p>
                  <p>{t('insights.reporting_date')}: {latest.reporting_date}</p>
                  <p>{t('insights.harvest.variety')}: {latest.variety || t('insights.price.not_specified')} · {t('insights.harvest.grade')}: {latest.grade || t('insights.price.not_specified')}</p>
                  <p>{t('insights.price.last_updated')}: {formatUpdated(listing?.last_synchronized_at ?? null)}</p>
                </div>
              </details>
            </>
          )}
      </Card>

      {(latest || forecastSupported.includes(commodity)) && (
        <div className="grid gap-6 xl:grid-cols-[1.35fr_.65fr]">
          <Card className="border border-border bg-card-bg p-5 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="text-lg font-bold text-foreground">{t('insights.history_title')}</h3><p className="text-xs text-neutral-500">{t('insights.history_sources')}</p></div>
              <TrendingUp className="h-5 w-5 text-forest-700 dark:text-[#8FBF2E]" />
            </div>
            <div className="mt-3 flex flex-wrap gap-1" aria-label={t('insights.price.historical_date_range')}>{(['7', '30', '90', '365'] as const).map(value => <button key={value} type="button" onClick={() => setHistoryRange(value)} className={`rounded-custom border px-2.5 py-1.5 text-xs font-semibold ${historyRange === value ? 'border-forest-900 bg-forest-900 text-white dark:border-[#8FBF2E] dark:bg-[#8FBF2E] dark:text-[#080d0a]' : 'border-border text-secondary-foreground hover:bg-neutral-100 dark:hover:bg-card-hover'}`}>{value === '365' ? t('insights.price.year') : `${value} ${t('insights.price.days')}`}</button>)}</div>
            <div className="mt-4 space-y-4">
              {latest && <section>
                <p className="text-xs font-semibold text-foreground">{t('insights.government_observations')}</p>
                {historyState === 'loading' || historyIdentity !== currentSeriesIdentity ? <LoadState>{t('insights.price.loading_government_history')}</LoadState>
                  : historyState === 'error' ? <div role="alert" className="mt-2 text-sm text-amber-700">{historyError} <button onClick={() => setHistoryRetry(value => value + 1)} className="underline">{t('insights.price.retry')}</button></div>
                  : historyState === 'empty' ? <LoadState>{t('insights.history_empty')}</LoadState>
                  : <>
                    <p className="mt-1 text-[11px] text-neutral-500">{t('insights.history_identity')}: {latest?.variety || t('insights.not_specified')} · {latest?.grade || t('insights.not_specified')} · {history.length} {t('insights.reporting_days')}</p>
                    {history.length === 1
                      ? <div className="mt-2"><HistoricalPointChart row={history[0]} /><p className="mt-2 text-xs text-neutral-500">{t('insights.history_one_day')}</p></div>
                      : <div className="mt-2 h-[260px]"><HistoricalChart rows={history} /></div>}
                  </>}
              </section>}
              {researchControlsAvailable && <section className="border-t border-border pt-4">
                <p className="text-xs font-semibold text-foreground">{t('insights.research_history_title')}</p>
                <p className="mt-1 text-[11px] text-neutral-500">{t('insights.research_history_limit')}</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">{t('insights.price.research_district')}
                    <select disabled={researchAccessRestricted || !forecastSupported.includes(commodity) || researchSeriesCommodity !== commodity || researchSeriesState !== 'ready'} className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60" value={researchDistrict} onChange={event => {
                      const nextDistrict = event.target.value
                      setResearchDistrict(nextDistrict)
                      setResearchMarketKey(activeResearchSeries.find(series => series.district === nextDistrict)?.market_key ?? '')
                    }}>
                      {[...new Set(activeResearchSeries.map(series => series.district))].sort().map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">{t('insights.price.research_market')}
                    <select disabled={researchAccessRestricted || !forecastSupported.includes(commodity) || researchSeriesCommodity !== commodity || researchSeriesState !== 'ready'} className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60" value={researchMarketKey} onChange={event => setResearchMarketKey(event.target.value)}>
                      {activeResearchSeries.filter(series => series.district === researchDistrict).map(series => <option key={series.market_key} value={series.market_key}>{series.market_key}</option>)}
                    </select>
                  </label>
                </div>
                {!forecastSupported.includes(commodity) ? <LoadState>{t('insights.price.no_authorized_research')}</LoadState>
                  : researchSeriesState === 'error' && (researchSeriesCommodity === commodity || researchAccessRestricted) ? <p role="alert" className="mt-2 text-sm text-amber-700">{researchSeriesError}</p>
                  : researchSeriesCommodity !== commodity || researchSeriesState === 'loading' ? <LoadState>{t('insights.price.loading_research_history')}</LoadState>
                  : researchSeriesState === 'empty' ? <LoadState>{t('insights.price.no_authorized_research')}</LoadState>
                  : researchHistoryState === 'loading' ? <LoadState>{t('insights.price.loading_research_history')}</LoadState>
                  : researchHistoryState === 'error' ? <LoadState>{researchHistoryError}</LoadState>
                  : researchHistoryState === 'empty' ? <LoadState>{t('insights.price.no_authorized_research')}</LoadState>
                  : researchHistory.length === 0 ? <LoadState>{t('insights.price.no_research_in_range')}</LoadState>
                    : <>
                      {researchDateRange && <p className="mt-2 text-[11px] text-neutral-500">{t('insights.price.selected_dates')}: {formatDate(researchDateRange.from)} – {formatDate(researchDateRange.to)} · {researchHistory.length} {t('insights.reporting_days')}</p>}
                      {researchHistory.length === 1
                        ? <div className="mt-2"><HistoricalPointChart row={researchHistory[0]} includeRange={false} /><p className="mt-2 text-xs text-neutral-500">{t('insights.price.one_research_observation')}</p></div>
                        : <div className="mt-2 h-[280px]"><ResearchHistoryChart rows={researchHistory} /></div>}
                    </>}
              </section>}
            </div>
          </Card>

          {latest && <Card className="border border-border bg-card-bg p-5 shadow-xs">
            <div><h3 className="text-lg font-bold text-foreground">{t('insights.price.market_comparison')}</h3><p className="text-xs text-neutral-500">{t('insights.price.comparable_on')} {formatDate(latest.reporting_date)}</p></div>
            {comparisonRows.length ? (
              <>
                <div className="mt-4" style={{ height: Math.max(180, comparisonRows.length * 56) }}><ResponsiveContainer width="100%" height="100%"><BarChart data={comparisonRows} layout="vertical" margin={{ left: 8, right: 12 }}><CartesianGrid strokeDasharray="3 3" horizontal={false} opacity={0.18} /><XAxis type="number" tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} /><YAxis type="category" dataKey="market" width={112} tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} /><Tooltip contentStyle={chartTooltipStyle} formatter={(value) => [Number(value).toLocaleString('en-IN'), t('insights.price.modal_price')]} labelFormatter={(label) => String(label)} /><Bar dataKey="modal" fill={chartSeriesColors.modal} radius={[0, 5, 5, 0]} /></BarChart></ResponsiveContainer></div>
                <details className="mt-3 text-xs text-neutral-500"><summary className="cursor-pointer font-semibold text-secondary-foreground">{t('insights.price.detailed_comparison')}</summary><div className="mt-2 overflow-x-auto"><table className="w-full"><thead><tr className="border-b border-border text-left"><th className="py-2 pr-3">{t('insights.market')}</th><th className="py-2 pr-3">{t('insights.price.modal')}</th><th className="py-2">{t('insights.price.variety_grade')}</th></tr></thead><tbody>{comparisonRows.map(row => <tr key={row.market} className="border-b border-border/60"><td className="py-2 pr-3">{row.market}</td><td className="py-2 pr-3">{row.modal.toLocaleString('en-IN')}</td><td className="py-2">{row.variety || t('insights.price.variety_unspecified')} · {row.grade || t('insights.price.grade_unspecified')}</td></tr>)}</tbody></table></div></details>
              </>
            ) : <LoadState>{t('insights.price.no_comparable_reports')}</LoadState>}
          </Card>}
        </div>
      )}

      {latest && (
        <Card className="border border-border bg-card-bg p-5 sm:p-6 shadow-xs">
          <div className="flex flex-col gap-3 border-b border-border pb-5 md:flex-row md:items-end md:justify-between">
            <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest-700 dark:text-[#8FBF2E]">{t('insights.price.price_forecast')}</p><h3 className="mt-1 text-xl font-bold text-foreground">{replay ? t('insights.historical_replay') : t('insights.persistence')}</h3></div>
            {replay && <span className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{t('insights.price.historical_demo_only')}</span>}
          </div>
          <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto]">
            {researchControlsAvailable ? (
              <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">{t('insights.forecast_method')}<select className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground" value={method} onChange={event => { setMethod(event.target.value); setForecasts([]); setForecastError('') }}><option value="persistence">{t('insights.persistence')}</option><option value="experimental_ml">{t('insights.price.experimental_ml')}</option></select></label>
            ) : (
              <div className="rounded-custom border border-border px-3 py-2.5 text-xs">
                <p className="font-semibold text-neutral-600 dark:text-neutral-400">{t('insights.forecast_method')}</p>
                <p className="mt-1 text-sm font-semibold text-foreground">{t('insights.persistence')}</p>
              </div>
            )}
            {researchControlsAvailable && replaySeriesState === 'ready' && replaySeries.length > 0 && <label className="flex items-end pb-1 text-xs font-semibold text-neutral-600 dark:text-neutral-400"><span className="flex items-center gap-2 rounded-custom border border-border px-3 py-2.5"><input type="checkbox" checked={replay} onChange={event => { setReplay(event.target.checked); setMethod(event.target.checked ? 'experimental_ml' : 'persistence'); setForecasts([]); setForecastError(''); setReplayHistoryError('') }} /><span>{t('insights.historical_replay')}</span></span></label>}
            {replay && researchControlsAvailable ? (
              <div className="grid gap-3 md:grid-cols-2 xl:col-span-2">
                <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">{t('insights.price.replay_district')}
                  <select disabled={researchAccessRestricted || replaySeriesState !== 'ready'} className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60" value={replayDistrict} onChange={event => {
                    const district = event.target.value
                    const market = replaySeries.find(series => series.district === district)?.market_key ?? ''
                    setReplayDistrict(district)
                    setReplayMarketKey(market)
                    setOrigin('')
                    setForecasts([])
                    setReplayHistoryError('')
                  }}>
                    {[...new Set(replaySeries.map(series => series.district))].sort().map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">{t('insights.price.replay_market')}
                  <select disabled={researchAccessRestricted || replaySeriesState !== 'ready'} className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60" value={replayMarketKey} onChange={event => { setReplayMarketKey(event.target.value); setOrigin(''); setForecasts([]); setReplayHistoryError('') }}>
                    {replaySeries.filter(series => series.district === replayDistrict).map(series => <option key={series.market_key} value={series.market_key}>{series.market_key}</option>)}
                  </select>
                </label>
                <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400 md:col-span-2">{t('insights.price.replay_origin')}
                  <select disabled={researchAccessRestricted || replayState !== 'ready'} className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60" value={origin} onChange={event => { setOrigin(event.target.value); setForecasts([]) }}>
                    <option value="">{t('insights.price.select_date')}</option>{replayDates.map(value => <option key={value} value={value}>{formatDate(value)}</option>)}
                  </select>
                </label>
              </div>
            ) : <div className="hidden xl:block" />}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-xs leading-relaxed text-neutral-500">{replay ? t('insights.price.replay_explanation') : method === 'persistence' ? t('insights.price.persistence_explanation') : t('insights.price.current_ml_restricted')}</p>
            <button
              disabled={forecastLoading || (replay && researchAccessRestricted) || (replay
                ? !forecastSupported.includes(commodity) || method !== 'experimental_ml' || !origin || replayDates.length === 0
                : !canRequestPriceForecast(commodity, 'current', method, '', 0, forecastLoading))}
              onClick={runForecast}
              className="inline-flex min-h-10 items-center justify-center rounded-custom bg-forest-900 px-4 py-2 text-sm font-semibold text-white shadow-xs disabled:cursor-not-allowed disabled:opacity-50"
            >
              {forecastLoading ? t('insights.price.generating') : replay ? t('insights.price.run_replay') : t('insights.price.generate_forecast')}
            </button>
          </div>
          {!researchControlsAvailable && (researchAccessRestricted || (researchSeriesCommodity === commodity && researchSeriesState !== 'loading')) && <p role="status" className="mt-3 rounded-custom border border-border bg-neutral-50/70 p-3 text-sm text-secondary-foreground dark:bg-card-hover/60">{t('insights.price.persistence_only_notice')}</p>}
          {replayState === 'error' && replay && !researchAccessRestricted && <p role="alert" className="mt-3 text-xs text-amber-700">{replayError} <button onClick={() => setReplayRetry(value => value + 1)} className="underline">{t('insights.price.retry')}</button></p>}
          {replay && replaySeriesState === 'error' && !researchAccessRestricted && <p role="alert" className="mt-3 text-xs text-amber-700">{replaySeriesError} <button onClick={() => setReplayRetry(value => value + 1)} className="underline">{t('insights.price.retry')}</button></p>}
          {replay && replaySeriesState === 'empty' && <p role="status" className="mt-3 text-xs text-neutral-500">{t('insights.price.replay_series_unavailable')}</p>}
          {replay && replayHistoryError && <p role="alert" className="mt-3 text-xs text-amber-700">{replayHistoryError}</p>}
          {forecastError && <p role="alert" className="mt-4 rounded-custom border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{forecastError}</p>}
          {forecasts.length > 0 && <ForecastResult forecasts={forecasts} replay={replay} replayHistory={replayHistory} replayOrigin={origin} />}
        </Card>
      )}
    </div>
  )
}

function MarketSelect({ label, value, onChange, children }: { label: string; value: string; onChange: (value: string) => void; children: React.ReactNode }) {
  return <label className="text-xs font-semibold text-neutral-600 dark:text-neutral-400">{label}<select className="mt-1 w-full rounded-custom border border-border bg-background px-3 py-2.5 text-sm text-foreground" value={value} onChange={event => onChange(event.target.value)}>{children}</select></label>
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-custom border border-border bg-neutral-50/70 p-4 dark:bg-card-hover/60"><p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{label}</p><p className="mt-2 break-words text-lg font-bold text-foreground">{value}</p></div>
}

function LoadState({ children }: { children: React.ReactNode }) {
  return <p role="status" className="mt-5 rounded-custom border border-border bg-neutral-50 px-4 py-3 text-sm text-neutral-500 dark:bg-card-hover/50">{children}</p>
}

function HistoricalPointChart({ row, includeRange = true }: { row: MarketObservation; includeRange?: boolean }) {
  const { t } = useLanguage()
  const data = [{ date: formatDate(row.reporting_date), modal: row.modal_price, min: row.min_price, max: row.max_price }]
  return <div className="h-[220px]"><ResponsiveContainer width="100%" height="100%"><LineChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 10 }}><CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} /><XAxis dataKey="date" tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} /><YAxis tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} /><Tooltip contentStyle={chartTooltipStyle} labelStyle={{ color: 'var(--foreground)', fontWeight: 700 }} /><Legend wrapperStyle={chartLegendStyle} /><Line type="linear" dataKey="modal" name={t('insights.price.modal')} stroke={chartSeriesColors.modal} strokeWidth={2} dot={{ r: 5, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} activeDot={{ r: 6, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} />{includeRange && <Line type="linear" dataKey="min" name={t('insights.minimum')} stroke={chartSeriesColors.minimum} dot={{ r: 4, fill: chartSeriesColors.minimum, stroke: chartSeriesColors.minimum }} activeDot={{ r: 5, fill: chartSeriesColors.minimum, stroke: chartSeriesColors.minimum }} />}{includeRange && <Line type="linear" dataKey="max" name={t('insights.maximum')} stroke={chartSeriesColors.maximum} dot={{ r: 4, fill: chartSeriesColors.maximum, stroke: chartSeriesColors.maximum }} activeDot={{ r: 5, fill: chartSeriesColors.maximum, stroke: chartSeriesColors.maximum }} />}</LineChart></ResponsiveContainer></div>
}

function HistoricalChart({ rows }: { rows: MarketObservation[] }) {
  const { t } = useLanguage()
  const data = rows.map(row => ({ date: formatDate(row.reporting_date), dateKey: row.reporting_date, modal: row.modal_price, min: row.min_price, max: row.max_price, variety: row.variety, grade: row.grade }))
  return <ResponsiveContainer width="100%" height="100%"><LineChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 10 }}><CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} /><XAxis dataKey="date" tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} minTickGap={28} /><YAxis tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} /><Tooltip content={({ active, payload }) => active && payload?.length ? <div className="rounded-custom border border-border bg-card-bg px-3 py-2 text-xs text-foreground shadow-lg"><p className="font-semibold">{payload[0].payload.date}</p><p style={{ color: chartSeriesColors.modal }}>{t('insights.price.modal')}: {payload[0].payload.modal.toLocaleString('en-IN')}</p><p><span style={{ color: chartSeriesColors.minimum }}>{t('insights.minimum')}: {payload[0].payload.min.toLocaleString('en-IN')}</span> · <span style={{ color: chartSeriesColors.maximum }}>{t('insights.maximum')}: {payload[0].payload.max.toLocaleString('en-IN')}</span></p>{payload[0].payload.variety && <p>{t('insights.harvest.variety')}: {payload[0].payload.variety}</p>}{payload[0].payload.grade && <p>{t('insights.harvest.grade')}: {payload[0].payload.grade}</p>}</div> : null} /><Legend wrapperStyle={chartLegendStyle} /><Line type="linear" dataKey="modal" name={t('insights.price.modal')} stroke={chartSeriesColors.modal} strokeWidth={2.5} dot={{ r: 3, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} activeDot={{ r: 4, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} /><Line type="linear" dataKey="min" name={t('insights.minimum')} stroke={chartSeriesColors.minimum} strokeWidth={1.5} dot={{ r: 2, fill: chartSeriesColors.minimum, stroke: chartSeriesColors.minimum }} activeDot={{ r: 3, fill: chartSeriesColors.minimum, stroke: chartSeriesColors.minimum }} /><Line type="linear" dataKey="max" name={t('insights.maximum')} stroke={chartSeriesColors.maximum} strokeWidth={1.5} dot={{ r: 2, fill: chartSeriesColors.maximum, stroke: chartSeriesColors.maximum }} activeDot={{ r: 3, fill: chartSeriesColors.maximum, stroke: chartSeriesColors.maximum }} /></LineChart></ResponsiveContainer>
}

function ResearchHistoryChart({ rows }: { rows: MarketObservation[] }) {
  const { t } = useLanguage()
  const data = rows.map(row => ({
    timestamp: Date.parse(`${row.reporting_date}T00:00:00.000Z`),
    date: formatDate(row.reporting_date),
    modal: row.modal_price,
  }))
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 10 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} />
        <XAxis
          type="number"
          dataKey="timestamp"
          domain={['dataMin', 'dataMax']}
          tickFormatter={timestamp => formatDate(new Date(Number(timestamp)).toISOString().slice(0, 10))}
          tick={chartAxisStyle}
          axisLine={chartAxisLineStyle}
          tickLine={chartAxisLineStyle}
          minTickGap={28}
        />
        <YAxis tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} />
        <Tooltip
          content={({ active, payload }) => active && payload?.length ? (
            <div className="rounded-custom border border-border bg-card-bg px-3 py-2 text-xs text-foreground shadow-lg">
              <p className="font-semibold">{payload[0].payload.date}</p>
              <p style={{ color: chartSeriesColors.modal }}>{t('insights.price.research_modal')}: {payload[0].payload.modal.toLocaleString('en-IN')}</p>
              <p className="mt-1 text-neutral-500">{t('insights.price.source_unit_unverified')}</p>
            </div>
          ) : null}
        />
        <Legend wrapperStyle={chartLegendStyle} />
        <Line type="linear" dataKey="modal" name={t('insights.price.research_modal')} stroke={chartSeriesColors.modal} strokeWidth={2.5} dot={{ r: 2.5, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} activeDot={{ r: 3.5, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} />
      </LineChart>
    </ResponsiveContainer>
  )
}

function ForecastResult({ forecasts, replay, replayHistory, replayOrigin }: { forecasts: Forecast[]; replay: boolean; replayHistory: MarketObservation[]; replayOrigin: string }) {
  const { t } = useLanguage()
  const available = forecasts.filter(item => item.status === 'available' && typeof item.predicted_price === 'number')
  const unavailable = forecasts.find(item => item.status !== 'available')
  const origin = forecasts[0]
  const forecastByHorizon = new Map(available.map(item => [item.horizon_days, item]))
  const originDate = replayOrigin || origin?.forecast_origin || ''
  const originTimestamp = originDate ? Date.parse(`${originDate}T00:00:00Z`) : 0
  const actualHistory = replay
    ? replayHistory
      .filter(row => row.reporting_date <= originDate)
      .slice(-90)
      .map(row => ({
        timestamp: Date.parse(`${row.reporting_date}T00:00:00Z`),
        date: formatDate(row.reporting_date),
        target: row.reporting_date,
        actual: row.modal_price,
        forecast: null,
        targetActual: null,
      }))
    : originTimestamp && typeof origin?.current_observed_price === 'number'
      ? [{ timestamp: originTimestamp, date: formatDate(originDate), target: originDate, actual: origin.current_observed_price, forecast: null, targetActual: null }]
      : []
  const forecastPoints = [1, 3, 7].map(days => {
    const item = forecastByHorizon.get(days)
    if (!item?.target_date) return null
    const targetTimestamp = Date.parse(`${item.target_date}T00:00:00Z`)
    const targetRow = replay ? replayHistory.find(row => row.reporting_date === item.target_date) : undefined
    return {
      timestamp: targetTimestamp,
      date: formatDate(item.target_date),
      target: item.target_date,
      actual: null,
      forecast: item.predicted_price,
      targetActual: targetRow?.modal_price ?? null,
    }
  }).filter((point): point is NonNullable<typeof point> => point !== null)
  const chartData = [...actualHistory, ...forecastPoints].sort((a, b) => a.timestamp - b.timestamp)
  const metrics = available.find(item => item.evaluation)?.evaluation
  const forecastCards: Array<{ label: string; value: string | number }> = [
    { label: t('insights.price.latest_observed'), value: forecasts[0]?.current_observed_price ?? t('insights.price.unavailable') },
    { label: `1 ${t('insights.price.predicted_days')}`, value: forecastByHorizon.get(1)?.predicted_price ?? t('insights.price.unavailable') },
    { label: `3 ${t('insights.price.predicted_days')}`, value: forecastByHorizon.get(3)?.predicted_price ?? t('insights.price.unavailable') },
    { label: `7 ${t('insights.price.predicted_days')}`, value: forecastByHorizon.get(7)?.predicted_price ?? t('insights.price.unavailable') },
  ]
  const statusCards: Array<{ label: string; value: string | number }> = [
    { label: t('insights.price.forecast_origin'), value: formatDate(forecasts[0]?.forecast_origin ?? '') },
    { label: t('insights.price.method'), value: replay ? t('insights.price.method_replay') : forecasts[0]?.method === 'persistence' ? t('insights.price.method_persistence') : t('insights.price.experimental_ml') },
    { label: t('insights.price.availability'), value: unavailable ? unavailable.status.replaceAll('_', ' ') : t('insights.price.available') },
    { label: t('insights.price.model'), value: forecasts[0]?.model_name ? `${forecasts[0].model_name} · ${forecasts[0].model_version ?? ''}`.trim() : t('insights.price.not_supplied') },
  ]
  const yValues = chartData.flatMap(point => [point.actual, point.forecast, point.targetActual]).filter((value): value is number => typeof value === 'number')
  const yMin = yValues.length ? Math.min(...yValues) : 0
  const yMax = yValues.length ? Math.max(...yValues) : 1
  const yPadding = Math.max((yMax - yMin) * 0.12, yMax * 0.02, 1)
  const yDomain: [number, number] = [Math.max(0, yMin - yPadding), yMax + yPadding]

  return (
    <div className="mt-5 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {forecastCards.map(card => <div key={card.label} className="rounded-custom border border-border bg-neutral-50/70 p-3 dark:bg-card-hover/50"><p className="text-[10px] font-bold uppercase tracking-wide text-neutral-500">{card.label}</p><p className="mt-1 text-sm font-semibold text-foreground">{typeof card.value === 'number' ? card.value.toLocaleString('en-IN') : card.value}</p></div>)}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {statusCards.map(card => <div key={card.label} className="rounded-custom border border-border bg-neutral-50/70 p-3 dark:bg-card-hover/50"><p className="text-[10px] font-bold uppercase tracking-wide text-neutral-500">{card.label}</p><p className="mt-1 text-sm font-semibold text-foreground">{typeof card.value === 'number' ? card.value.toLocaleString('en-IN') : card.value}</p></div>)}
      </div>

      {available.length > 0 ? (
        <div className="rounded-custom border border-border p-4">
          <div className="mb-3 flex items-center justify-between gap-3"><div><h4 className="text-sm font-bold text-foreground">{replay ? t('insights.price.historical_replay_chart') : t('insights.price.forecast_result_chart')}</h4><p className="text-xs text-neutral-500">{t('insights.price.chart_actual_estimate_note')}</p></div><CalendarDays className="h-4 w-4 text-neutral-400" /></div>
          {replay && replayOrigin === '2026-04-19' && <p className="mb-3 rounded-custom border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{t('insights.price.forecast_target_note')}</p>}
          <div className="h-[320px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 16, right: 24, left: 4, bottom: 28 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.5} />
                <XAxis
                  type="number"
                  dataKey="timestamp"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={timestamp => formatDate(new Date(Number(timestamp)).toISOString().slice(0, 10))}
                  tick={chartAxisStyle}
                  axisLine={chartAxisLineStyle}
                  tickLine={chartAxisLineStyle}
                  minTickGap={40}
                />
                <YAxis domain={yDomain} tick={chartAxisStyle} axisLine={chartAxisLineStyle} tickLine={chartAxisLineStyle} width={56} />
                <Tooltip
                  contentStyle={chartTooltipStyle}
                  labelStyle={{ color: 'var(--foreground)', fontWeight: 700 }}
                  formatter={(value, name) => [typeof value === 'number' ? value.toLocaleString('en-IN') : t('insights.price.unavailable'), name === 'actual' ? t('insights.price.actual_observed') : name === 'targetActual' ? t('insights.price.actual_target') : t('insights.price.forecast_estimate')]}
                  labelFormatter={(_, payload) => payload?.[0]?.payload?.date ? payload[0].payload.date : ''}
                />
                <Legend wrapperStyle={chartLegendStyle} />
                {originTimestamp > 0 && (
                  <ReferenceLine
                    x={originTimestamp}
                    stroke="var(--muted-foreground)"
                    strokeDasharray="4 4"
                    label={{ value: t('insights.price.forecast_origin_label'), fill: 'var(--foreground)', fontSize: 11, position: 'insideTopLeft' }}
                  />
                )}
                <Line type="linear" dataKey="actual" name={t('insights.price.actual_observed')} stroke={chartSeriesColors.modal} strokeWidth={2} dot={{ r: 3, fill: chartSeriesColors.modal, stroke: chartSeriesColors.modal }} connectNulls={false} />
                <Line type="linear" dataKey="forecast" name={t('insights.price.forecast_estimate')} stroke="#d97706" strokeDasharray="7 5" strokeWidth={2.5} dot={{ r: 5 }} connectNulls={false} />
                <Line type="linear" dataKey="targetActual" name={t('insights.price.actual_target')} stroke="#2563eb" strokeWidth={2} dot={{ r: 4 }} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">{available.sort((a, b) => a.horizon_days - b.horizon_days).map(item => {
            const originValue = origin?.current_observed_price ?? 0
            const predicted = item.predicted_price ?? 0
            const absoluteChange = predicted - originValue
            const percentageChange = originValue !== 0 ? (absoluteChange / originValue) * 100 : 0
            return <div key={item.horizon_days} className="rounded-custom border border-border p-3"><p className="text-xs text-neutral-500">{item.horizon_days} {t('insights.price.estimate_days')}</p><p className="mt-1 text-xl font-bold text-foreground">{item.predicted_price?.toLocaleString('en-IN')}</p><p className="text-[11px] text-neutral-500">{t('insights.price.target')}: {formatDate(item.target_date)}</p><p className="mt-1 text-[11px] font-semibold text-foreground">{absoluteChange >= 0 ? '+' : ''}{absoluteChange.toLocaleString('en-IN', { maximumFractionDigits: 2 })} · {percentageChange >= 0 ? '+' : ''}{percentageChange.toFixed(2)}%</p></div>
          })}</div>
        </div>
      ) : <div className="rounded-custom border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"><p className="font-semibold">{unavailable?.status === 'insufficient_history' ? t('insights.price.current_prediction_unavailable') : t('insights.price.forecast_unavailable')}</p><p className="mt-1 text-xs">{unavailable?.unavailable_reason || t('insights.price.unusable_prediction')}</p></div>}

      {metrics && <details className="rounded-custom border border-border px-4 py-3"><summary className="cursor-pointer text-sm font-semibold text-foreground">{t('insights.price.historical_model_performance')}</summary><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">{Object.entries(metrics).map(([key, value]) => <div key={key} className="rounded-custom border border-border p-3"><p className="text-[10px] font-bold uppercase text-neutral-500">{key}</p><p className="mt-1 text-sm font-semibold">{key === 'mape' ? `${Number(value).toFixed(2)}%` : Number(value).toLocaleString('en-IN', { maximumFractionDigits: 4 })}</p></div>)}</div></details>}
      <details className="rounded-custom border border-border px-4 py-3 text-xs text-neutral-500"><summary className="cursor-pointer font-semibold text-secondary-foreground">{t('insights.price.model_forecast_details')}</summary><div className="mt-3 space-y-1">{forecasts.map(item => <p key={item.horizon_days}>{item.horizon_days} {t('insights.price.days_word')} · {t('insights.price.origin')} {item.forecast_origin} · {t('insights.price.target')} {item.target_date} · {t('insights.price.method')} {item.method} · {t('insights.price.model')} {item.model_name || t('insights.price.not_supplied')} {item.model_version || ''} · {t('insights.price.status')} {item.status} · {t('insights.price.source_unit')}: {t('insights.price.unverified')}</p>)}</div></details>
    </div>
  )
}
