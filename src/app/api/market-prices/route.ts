import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { COMMODITIES, observationAgeDays, observationFreshness } from '@/lib/market-prices/agmarknet'
import { getCachedPublicMarketPriceRead, PublicMarketPriceReadError, retryPublicMarketPriceRead } from '@/lib/market-prices/public-read'
import { checkPublicRateLimit } from '@/lib/market-prices/public-access'
import { createPublicDataClient } from '@/lib/supabase/public-server'

export const dynamic = 'force-dynamic'
const querySchema = z.object({
  mode: z.enum(['series', 'history']).default('series'),
  district: z.string().trim().min(1).max(100).refine(value => !/[%_*]/.test(value)).optional(),
  market: z.string().trim().min(1).max(120).refine(value => !/[%_*]/.test(value)).optional(),
  commodity: z.enum(COMMODITIES).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(500),
}).strict()

function validDate(value: string | undefined) {
  if (!value) return true
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function publicObservationId(row: Record<string, unknown>) {
  return [row.commodity, row.district, row.market_key, row.reporting_date, row.variety ?? '', row.grade ?? ''].join(':')
}

export async function GET(request: NextRequest) {
  const limited = checkPublicRateLimit(request, 'read')
  if (limited) return limited
  const startedAt = Date.now()
  const entries = [...request.nextUrl.searchParams.entries()]
  const allowed = new Set(['mode', 'district', 'market', 'commodity', 'from', 'to', 'limit'])
  if (entries.some(([key]) => !allowed.has(key)) || new Set(entries.map(([key]) => key)).size !== entries.length) return NextResponse.json({ error: 'Unknown or repeated market-price query parameter.' }, { status: 400 })
  const params = Object.fromEntries(entries)
  const parsed = querySchema.safeParse(params)
  if (!parsed.success || !validDate(parsed.data?.from) || !validDate(parsed.data?.to)
    || (parsed.success && parsed.data.from && parsed.data.to && parsed.data.from > parsed.data.to)) {
    return NextResponse.json({ error: 'Invalid market-price filters.' }, { status: 400 })
  }
  const input = parsed.data
  const rpcLimit = input.mode === 'history' ? Math.min(input.limit, 365) : input.limit
  const cacheKey = JSON.stringify({
    mode: input.mode,
    commodity: input.commodity ?? null,
    district: input.district ?? null,
    market: input.market ?? null,
    from: input.from ?? null,
    to: input.to ?? null,
    limit: rpcLimit,
  })
  let upstreamStatus: number | null = null
  try {
    const cachedRead = await getCachedPublicMarketPriceRead(
      cacheKey,
      async () => {
        const supabase = createPublicDataClient({ onUpstreamResponse: status => { upstreamStatus = status } })
        const result = await retryPublicMarketPriceRead(
          async () => {
            upstreamStatus = null
            const { data, error } = await supabase.rpc('get_public_market_price_observations', {
              p_commodity: input.commodity ?? null,
              p_district: input.district ?? null,
              p_market_key: input.market ?? null,
              p_from: input.from ?? null,
              p_to: input.to ?? null,
              p_limit: rpcLimit,
            })
            return { data: data ?? [], error }
          },
          () => upstreamStatus,
          undefined,
          failure => {
            console.warn('Transient public market-price upstream failure; retrying.', {
              duration_ms: Date.now() - startedAt,
              category: failure.category,
              upstream_status: failure.status ?? upstreamStatus,
              timed_out: failure.timedOut,
              attempt: failure.attempts,
            })
          },
        )
        if (result.retries > 0) {
          console.info('Public market-price lookup recovered after retry.', {
            duration_ms: Date.now() - startedAt,
            attempts: result.attempts,
            upstream_status: upstreamStatus,
          })
        }
        return result.data
      },
      error => {
        if (!(error instanceof PublicMarketPriceReadError) || !error.retryable) return false
        console.warn('Public market-price response served from stale cache.', {
          duration_ms: Date.now() - startedAt,
          category: error.category,
          upstream_status: error.status ?? upstreamStatus,
          timed_out: error.timedOut,
          attempts: error.attempts,
          stale_cache: true,
        })
        return true
      },
    )
    const data = cachedRead.value
    const todayParts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
    const today = `${todayParts.find(part => part.type === 'year')?.value}-${todayParts.find(part => part.type === 'month')?.value}-${todayParts.find(part => part.type === 'day')?.value}`
    const observations = data.map((raw: Record<string, unknown>) => ({
      id: publicObservationId(raw), source: raw.source, district: raw.district, market: raw.market,
      market_key: raw.market_key, commodity: raw.commodity, variety: raw.variety, grade: raw.grade,
      reporting_date: typeof raw.reporting_date === 'string' ? raw.reporting_date : String(raw.reporting_date),
      min_price: Number(raw.min_price), max_price: Number(raw.max_price), modal_price: Number(raw.modal_price),
      price_unit: raw.price_unit, last_synchronized_at: raw.last_synchronized_at,
    })).filter((row: { min_price: number; max_price: number; modal_price: number }) =>
      [row.min_price, row.max_price, row.modal_price].every(Number.isFinite))
      .map((row: Record<string, unknown> & { reporting_date: string }) => ({
        ...row, reported_today: row.reporting_date === today,
        age_days: observationAgeDays(row.reporting_date, today), freshness: observationFreshness(row.reporting_date, today),
      }))
    const responseBody = {
      source: 'data.gov.in:9ef84268-d588-465a-a308-a864a43d0070', observations,
      count: observations.length, today_ist: today,
      last_synchronized_at: observations[0]?.last_synchronized_at ?? null,
      available: observations.length > 0,
      districts: [...new Set(observations.map((row: { district: string }) => row.district))].sort(),
      markets: [...new Map(observations.map((row: { market: string; market_key: string; district: string }) => [row.market_key, { market: row.market, market_key: row.market_key, district: row.district }])).values()],
      commodities: [...new Set(observations.map((row: { commodity: string }) => row.commodity))].sort(),
      cache: {
        status: cachedRead.cacheStatus,
        cached_at: new Date(cachedRead.storedAt).toISOString(),
        age_seconds: Math.floor(cachedRead.ageMs / 1000),
      },
    }
    if (new TextEncoder().encode(JSON.stringify(responseBody)).byteLength > 512_000) {
      return NextResponse.json({ error: 'Market observations response exceeded the allowed size.' }, { status: 502 })
    }
    const cacheControl = cachedRead.cacheStatus === 'stale'
      ? 'no-store'
      : 'public, s-maxage=30'
    return NextResponse.json(responseBody, { headers: { 'Cache-Control': cacheControl } })
  } catch (error) {
    const failure = error instanceof PublicMarketPriceReadError
      ? error
      : new PublicMarketPriceReadError('unknown', upstreamStatus, 1, false, false)
    console.error('Public market-price lookup failed.', {
      duration_ms: Date.now() - startedAt,
      category: failure.category,
      upstream_status: failure.status ?? upstreamStatus,
      timed_out: failure.timedOut,
      attempts: failure.attempts,
    })
    return NextResponse.json({
      error: failure.category === 'permission'
        ? 'Public market observations are unavailable because the read is not authorized.'
        : 'Public market observations are temporarily unavailable.',
    }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
