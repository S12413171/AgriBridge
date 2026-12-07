import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkPublicRateLimit } from '@/lib/market-prices/public-access'

export const dynamic = 'force-dynamic'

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
  if (process.env.HISTORICAL_RESEARCH_PUBLIC_ACCESS !== 'true') {
    return NextResponse.json({
      error: 'Historical research data access is restricted pending redistribution authorization.',
    }, { status: 403 })
  }
  const limited = checkPublicRateLimit(request, 'read')
  if (limited) return limited
  const entries = [...request.nextUrl.searchParams.entries()]
  const allowed = new Set(['mode', 'commodity', 'district', 'market', 'from', 'to', 'limit'])
  if (entries.some(([key]) => !allowed.has(key)) || new Set(entries.map(([key]) => key)).size !== entries.length) {
    return NextResponse.json({ error: 'Invalid historical market query.' }, { status: 400 })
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
    return NextResponse.json({ error: 'Historical research data service is unavailable.' }, { status: 503 })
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
    if (!response.ok) return NextResponse.json({ error: 'Historical research observations are unavailable.' }, { status: response.status === 422 ? 422 : 503 })
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error && error.name === 'AbortError' ? 'Historical service timed out.' : 'Historical service is unavailable.' }, { status: 504 })
  } finally {
    clearTimeout(timeout)
  }
}
