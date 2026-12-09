export type MarketObservation = {
  id: number | string
  source: string
  district: string
  market: string
  market_key: string
  commodity: string
  variety: string | null
  grade: string | null
  reporting_date: string
  min_price: number
  max_price: number
  modal_price: number
  price_unit: string
  last_synchronized_at: string
  freshness?: string
  age_days?: number
}

export type MarketPriceListing = {
  observations: MarketObservation[]
  districts: string[]
  markets: { market: string; market_key: string; district: string }[]
  commodities: string[]
  last_synchronized_at: string | null
}

export type MarketPriceLoadState = 'loading' | 'ready' | 'empty' | 'rate-limited' | 'error'

export function parseMarketPriceListing(value: unknown): MarketPriceListing | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const payload = value as Partial<MarketPriceListing> & { source?: unknown }
  if (typeof payload.source !== 'string' || !Array.isArray(payload.observations) || !Array.isArray(payload.commodities)) return null
  if (!payload.observations.every(item => !!item && typeof item === 'object'
    && typeof item.commodity === 'string' && typeof item.district === 'string'
    && typeof item.market === 'string' && typeof item.market_key === 'string'
    && typeof item.reporting_date === 'string' && Number.isFinite(item.min_price)
    && Number.isFinite(item.max_price) && Number.isFinite(item.modal_price))) return null
  return payload as MarketPriceListing
}

export function commodityDistricts(listing: MarketPriceListing | null, commodity: string) {
  return [...new Set((listing?.observations ?? []).filter(row => row.commodity === commodity).map(row => row.district))].sort()
}

export function districtMarkets(listing: MarketPriceListing | null, commodity: string, district: string) {
  return [...new Map((listing?.observations ?? []).filter(row => row.commodity === commodity && row.district === district)
    .map(row => [row.market_key, { key: row.market_key, name: row.market }])).values()]
}

export function selectedMarketObservations(listing: MarketPriceListing | null, commodity: string, district: string, marketKey: string) {
  return (listing?.observations ?? []).filter(row => row.commodity === commodity && row.district === district && row.market_key === marketKey)
    .slice().sort((a, b) => b.reporting_date.localeCompare(a.reporting_date))
}

export function marketHistoryRange(latestDate: string, days: 7 | 30 | 90 | 365) {
  const end = new Date(`${latestDate}T00:00:00.000Z`)
  if (!Number.isFinite(end.getTime()) || end.toISOString().slice(0, 10) !== latestDate) return null
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - days + 1)
  return { from: start.toISOString().slice(0, 10), to: latestDate }
}

export function selectMarketHistory(
  rows: readonly MarketObservation[],
  selection: Pick<MarketObservation, 'commodity' | 'district' | 'market_key' | 'variety' | 'grade'>,
  from: string,
  to: string,
) {
  return rows.filter(row => row.commodity === selection.commodity
    && row.district === selection.district
    && row.market_key === selection.market_key
    && row.variety === selection.variety
    && row.grade === selection.grade
    && row.reporting_date >= from
    && row.reporting_date <= to)
    .slice()
    .sort((a, b) => a.reporting_date.localeCompare(b.reporting_date))
}

export function resolveMarketSelection(listing: MarketPriceListing | null, commodity: string, preferredDistrict: string, preferredMarketKey: string) {
  const districts = commodityDistricts(listing, commodity)
  const district = districts.includes(preferredDistrict) ? preferredDistrict : districts[0] ?? ''
  const markets = districtMarkets(listing, commodity, district)
  const marketKey = markets.some(market => market.key === preferredMarketKey) ? preferredMarketKey : markets[0]?.key ?? ''
  return { districts, district, markets, marketKey }
}

export function canRequestPriceForecast(commodity: string, mode: 'current' | 'historical_replay', method: string, origin: string, replayDateCount: number, loading: boolean) {
  if (loading || !['Tomato', 'Onion', 'Potato'].includes(commodity)) return false
  if (mode === 'historical_replay') return method === 'experimental_ml' && !!origin && replayDateCount > 0
  return !!method && ['persistence', 'experimental_ml'].includes(method)
}

export function historicalUnavailableMessage(status: number, error: unknown) {
  const code = error && typeof error === 'object' && 'error' in error && typeof error.error === 'string'
    ? error.error
    : ''
  if (status === 401) return 'Historical research service authentication failed. Please contact the service administrator.'
  if (status === 403) return code === 'historical_research_restricted' || code.includes('authorization') || code.includes('disabled')
    ? 'Historical research is restricted to local loopback development unless public access is separately authorized.'
    : 'The historical research service denied access.'
  if (status === 422) {
    if (code === 'unsupported_commodity') return 'Historical research is not available for this commodity.'
    if (code === 'unsupported_market_series') return 'No exact historical dataset series matches this market selection.'
    if (code === 'ambiguous_market_identity') return 'This market identity is ambiguous in the historical dataset.'
    return 'The selected historical market filters are not supported.'
  }
  if (status === 400) return 'The selected historical market filters are not supported.'
  if (status === 502) return 'The historical service returned an invalid response.'
  if (status === 504) return 'The historical service request timed out.'
  if (status === 503) {
    if (code.includes('authentication')) return 'Historical research service authentication failed. Please contact the service administrator.'
    if (code.includes('not configured')) return 'The historical research service is not configured.'
    if (code.includes('returned an error')) return 'The historical research service returned an error.'
    return 'The historical research service is unreachable.'
  }
  return 'Historical research is unavailable.'
}

export function isHistoricalResearchRestricted(status: number, error: unknown) {
  return status === 403
    && !!error && typeof error === 'object'
    && 'error' in error && error.error === 'historical_research_restricted'
}

export function localizedHistoricalUnavailableMessage(status: number, error: unknown, t: (key: string) => string) {
  const message = historicalUnavailableMessage(status, error).toLowerCase()
  let key = 'research_unavailable'

  if (status === 403) {
    key = message.includes('restricted') ? 'research_restricted' : 'research_access_denied'
  } else if (status === 401 || message.includes('authentication failed')) {
    key = 'research_authentication_failed'
  } else if (status === 422) {
    if (message.includes('not available for this commodity')) key = 'research_unsupported_commodity'
    else if (message.includes('exact historical dataset series')) key = 'research_unsupported_market'
    else if (message.includes('ambiguous')) key = 'research_ambiguous_market'
    else key = 'research_invalid_filters'
  } else if (status === 400) {
    key = 'research_invalid_filters'
  } else if (status === 502) {
    key = 'research_invalid_response'
  } else if (status === 504) {
    key = 'research_timeout'
  } else if (status === 503) {
    if (message.includes('not configured')) key = 'research_not_configured'
    else if (message.includes('returned an error')) key = 'research_upstream_error'
    else key = 'research_unreachable'
  }

  return t(`insights.price.${key}`)
}
