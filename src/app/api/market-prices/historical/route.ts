import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkPublicRateLimit } from '@/lib/market-prices/public-access'
import {
  historicalResearchRestrictedResponse,
  isHistoricalResearchAccessEnabled,
} from '@/lib/market-prices/historical-research-access'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const supportedCommodities = ['Tomato', 'Onion', 'Potato']
const safeServiceErrors = new Set([
  'unsupported_commodity',
  'unsupported_market_series',
  'ambiguous_market_identity',
  'invalid_date_range',
])

const querySchema = z.object({
  mode: z.enum(['series', 'observations']),
  commodity: z.enum(['Tomato', 'Onion', 'Potato']),
  district: z.string().trim().min(1).max(100).optional(),
  market: z.string().trim().min(1).max(120).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(365).default(365),
}).strict()

export async function GET(request: NextRequest) {
  if (!isHistoricalResearchAccessEnabled()) return historicalResearchRestrictedResponse()
  const limited = checkPublicRateLimit(request, 'read')
  if (limited) return limited
  const entries = [...request.nextUrl.searchParams.entries()]
  const allowed = new Set(['mode', 'commodity', 'district', 'market', 'from', 'to', 'limit'])
  if (entries.some(([key]) => !allowed.has(key)) || new Set(entries.map(([key]) => key)).size !== entries.length) {
    return NextResponse.json({ error: 'Invalid historical market query.' }, { status: 400 })
  }
  const requestedCommodity = request.nextUrl.searchParams.get('commodity')
  if (requestedCommodity && !supportedCommodities.includes(requestedCommodity)) {
    return NextResponse.json({ error: 'unsupported_commodity' }, { status: 422 })
  }
  const parsed = querySchema.safeParse(Object.fromEntries(entries))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid historical market filters.' }, { status: 400 })
  const input = parsed.data
  if (input.mode === 'observations' && (!input.district || !input.market)) {
    return NextResponse.json({ error: 'District and market are required for historical observations.' }, { status: 400 })
  }
  if (input.from && input.to && input.from > input.to) {
    return NextResponse.json({ error: 'The historical date range is invalid.' }, { status: 400 })
  }

  const serviceUrl = process.env.PRICE_FORECAST_SERVICE_URL
  const serviceToken = process.env.PRICE_FORECAST_SERVICE_TOKEN
  if (!serviceUrl || !serviceToken || serviceToken.length < 32) {
    return NextResponse.json({ error: 'Historical research service is not configured.' }, { status: 503 })
  }
  const upstream = new URL(`${serviceUrl.replace(/\/+$/, '')}/${input.mode === 'series' ? 'historical-series' : 'historical-observations'}`)
  upstream.searchParams.set('commodity', input.commodity)
  if (input.district) upstream.searchParams.set('district', input.district)
  if (input.market) upstream.searchParams.set('market_key', input.market)
  if (input.from) upstream.searchParams.set('from', input.from)
  if (input.to) upstream.searchParams.set('to', input.to)
  if (input.mode === 'observations') upstream.searchParams.set('limit', String(input.limit))

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8_000)
  try {
    const response = await fetch(upstream, {
      headers: { Authorization: `Bearer ${serviceToken}` },
      cache: 'no-store',
      signal: controller.signal,
    })
    const text = await response.text()
    if (text.length > 256_000) return NextResponse.json({ error: 'Historical response exceeded the allowed size.' }, { status: 502 })
    let payload: unknown
    try { payload = JSON.parse(text) } catch { return NextResponse.json({ error: 'Historical service returned an invalid response.' }, { status: 502 }) }
    if (!response.ok) {
      const detail = payload && typeof payload === 'object' && 'detail' in payload && typeof payload.detail === 'string'
        ? payload.detail
        : ''
      if (response.status === 401) {
        return NextResponse.json({ error: 'Historical research service authentication failed.' }, { status: 503 })
      }
      if (response.status === 403) {
        return NextResponse.json({ error: 'Historical research service denied access.' }, { status: 403 })
      }
      if (response.status === 422) {
        return NextResponse.json({
          error: safeServiceErrors.has(detail) ? detail : 'invalid_historical_selection',
        }, { status: 422 })
      }
      return NextResponse.json({
        error: response.status >= 500 ? 'Historical research service returned an error.' : 'Historical research service endpoint is unavailable.',
      }, { status: 503 })
    }
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'AbortError'
    return NextResponse.json({
      error: timedOut ? 'Historical service timed out.' : 'Historical research service is unreachable.',
    }, { status: timedOut ? 504 : 503 })
  } finally {
    clearTimeout(timeout)
  }
}
