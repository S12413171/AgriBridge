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
