import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { acquireForecastSlot, checkPublicRateLimit } from '@/lib/market-prices/public-access'
import {
  historicalResearchRestrictedResponse,
  isHistoricalResearchAccessEnabled,
} from '@/lib/market-prices/historical-research-access'
import { createPublicDataClient } from '@/lib/supabase/public-server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
const schema = z.object({
  mode: z.enum(['current', 'historical_replay']).default('current'),
  commodity: z.enum(['Tomato', 'Onion', 'Potato']),
  district: z.string().trim().min(1).max(100),
  market_key: z.string().trim().min(1).max(120),
  method: z.enum(['persistence', 'experimental_ml']),
  horizon_days: z.union([z.literal(1), z.literal(3), z.literal(7)]),
  forecast_origin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict()
const MAX_OBSERVATIONS = 500
const MAX_RESPONSE_BYTES = 64_000
const replayOptionsCache = new Map<string, { expiresAt: number; payload: unknown }>()

function jsonSafe(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

async function readBounded(response: Response, maximum: number) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > maximum) { await reader.cancel(); throw new Error('upstream_response_too_large') }
    text += decoder.decode(value, { stream: true })
  }
}

async function readRequestBody(request: Request, maximum: number) {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maximum) throw new RangeError('request_too_large')
  const reader = request.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    bytes += value.byteLength
    if (bytes > maximum) { await reader.cancel(); throw new RangeError('request_too_large') }
    text += decoder.decode(value, { stream: true })
  }
}

export async function POST(request: NextRequest) {
  let raw: unknown
  try {
    const text = await readRequestBody(request, 8_000)
    raw = JSON.parse(text)
  } catch (error) {
    if (error instanceof RangeError) return NextResponse.json({ error: 'Request is too large.' }, { status: 413 })
    return NextResponse.json({ error: 'A valid JSON request is required.' }, { status: 400 })
  }
  if (jsonSafe(raw) && raw.mode === 'historical_replay' && !isHistoricalResearchAccessEnabled()) {
    return historicalResearchRestrictedResponse()
  }
  const limited = checkPublicRateLimit(request, 'forecast')
  if (limited) return limited
  const parsed = schema.safeParse(raw)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid commodity, district, market, method, horizon, or mode.', issues: parsed.error.issues.map((issue) => issue.path.join('.')) }, { status: 400 })
  const input = parsed.data
  if (input.mode === 'current' && input.forecast_origin) return NextResponse.json({ error: 'Current forecast origin is derived from observations.' }, { status: 400 })
  if (input.mode === 'historical_replay' && !input.forecast_origin) return NextResponse.json({ error: 'Historical replay requires an observed origin date.' }, { status: 400 })
  if (input.district.includes('%') || input.district.includes('_') || input.market_key.includes('%') || input.market_key.includes('_')) return NextResponse.json({ error: 'Invalid market identity.' }, { status: 400 })
  const serviceUrl = process.env.PRICE_FORECAST_SERVICE_URL
  const serviceToken = process.env.PRICE_FORECAST_SERVICE_TOKEN
  if (!serviceUrl || !serviceToken || serviceToken.length < 32) return NextResponse.json({ error: 'Price forecasting service is unavailable because it is not configured.' }, { status: 503 })
  const releaseSlot = acquireForecastSlot()
  if (!releaseSlot) return NextResponse.json({ error: 'Forecast capacity is temporarily full. Please retry shortly.' }, { status: 503, headers: { 'Retry-After': '2' } })
  try {
  let observations: Record<string, unknown>[] = []
  if (input.mode === 'current') {
    try {
      const supabase = createPublicDataClient()
      const { data, error } = await supabase.rpc('get_public_market_price_observations', {
        p_commodity: input.commodity, p_district: input.district, p_market_key: input.market_key,
        p_from: null, p_to: null, p_limit: MAX_OBSERVATIONS,
      })
      if (error) {
        console.error('Public forecast observation lookup failed:', { code: error.code })
        return NextResponse.json({ error: 'Market observations are temporarily unavailable.' }, { status: 503 })
      }
      const mapped = (data ?? []).map((row: Record<string, unknown>) => ({
        district: row.district, market_key: row.market_key, commodity: row.commodity,
        reporting_date: row.reporting_date, min_price: Number(row.min_price), max_price: Number(row.max_price), modal_price: Number(row.modal_price),
        price_unit: row.price_unit, variety: row.variety, grade: row.grade, original_commodity: row.commodity,
        last_synchronized_at: row.last_synchronized_at,
      })) as Record<string, unknown>[]
      observations = mapped.filter(row => [row.min_price, row.max_price, row.modal_price].every(value => typeof value === 'number' && Number.isFinite(value)))
    } catch {
      return NextResponse.json({ error: 'Market observations are temporarily unavailable.' }, { status: 503 })
    }
    if (!observations.length) return NextResponse.json({ error: 'current_observations_required', status: 'unavailable' }, { status: 422 })
  }
  const body = input.mode === 'current' ? { ...input, observations } : { ...input }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12_000)
  try {
    const upstream = await fetch(`${serviceUrl.replace(/\/+$/, '')}/forecast`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceToken}` },
      body: JSON.stringify(body), signal: controller.signal, cache: 'no-store',
    })
    let text: string
    try { text = await readBounded(upstream, MAX_RESPONSE_BYTES) } catch { return NextResponse.json({ error: 'Forecast service response exceeded the allowed size.' }, { status: 502 }) }
    let result: unknown
    try { result = JSON.parse(text) } catch { return NextResponse.json({ error: 'Forecast service returned an invalid response.' }, { status: 502 }) }
    if (!upstream.ok) {
      const detail = jsonSafe(result) && typeof result.detail === 'string' ? result.detail : ''
      const status = upstream.status === 422 ? 422 : upstream.status === 401 ? 503 : 502
      return NextResponse.json({ error: detail || 'Forecast service is temporarily unavailable.' }, { status })
    }
    if (!jsonSafe(result) || !['available', 'stale_data', 'insufficient_history', 'unavailable'].includes(String(result.status))
      || (result.predicted_price !== null && (typeof result.predicted_price !== 'number' || !Number.isFinite(result.predicted_price)))
      || result.price_unit_status !== 'unverified' || typeof result.forecast_origin !== 'string' || typeof result.target_date !== 'string') {
      return NextResponse.json({ error: 'Forecast service returned an invalid response.' }, { status: 502 })
    }
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'AbortError'
    return NextResponse.json({ error: timedOut ? 'Price forecasting timed out.' : 'Price forecasting service is unavailable.' }, { status: timedOut ? 504 : 503 })
  } finally { clearTimeout(timeout) }
  } finally { releaseSlot() }
}

export async function GET(request: NextRequest) {
  if (!isHistoricalResearchAccessEnabled()) return historicalResearchRestrictedResponse()
  const limited = checkPublicRateLimit(request, 'replay-options')
  if (limited) return limited
  const params = request.nextUrl.searchParams
  if ([...params.keys()].some(key => !['commodity', 'district', 'market_key'].includes(key))
    || [...new Set(params.keys())].some(key => params.getAll(key).length !== 1)) return NextResponse.json({ error: 'Invalid replay series.' }, { status: 400 })
  const districtSchema = z.string().trim().min(1).max(100).refine(value => !/[%_*]/.test(value))
  const marketSchema = z.string().trim().min(1).max(120).refine(value => !/[%_*]/.test(value))
  const query = z.object({ commodity: z.enum(['Tomato', 'Onion', 'Potato']), district: districtSchema, market_key: marketSchema }).safeParse({ commodity: params.get('commodity'), district: params.get('district'), market_key: params.get('market_key') })
  if (!query.success) return NextResponse.json({ error: 'Invalid replay series.' }, { status: 400 })
  const cacheKey = JSON.stringify(query.data)
  const cached = replayOptionsCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json(cached.payload, { headers: { 'Cache-Control': 'private, s-maxage=300, stale-while-revalidate=600' } })
  }
  const serviceUrl = process.env.PRICE_FORECAST_SERVICE_URL
  const serviceToken = process.env.PRICE_FORECAST_SERVICE_TOKEN
  if (!serviceUrl || !serviceToken || serviceToken.length < 32) return NextResponse.json({ error: 'Price forecasting service is unavailable because it is not configured.' }, { status: 503 })
  const abort = new AbortController(); const timeout = setTimeout(() => abort.abort(), 8_000)
  try {
    const url = new URL(`${serviceUrl.replace(/\/+$/, '')}/replay-options`)
    url.search = new URLSearchParams(query.data).toString()
    const response = await fetch(url, { headers: { Authorization: `Bearer ${serviceToken}` }, signal: abort.signal, cache: 'no-store' })
    let text: string
    try { text = await readBounded(response, 20_000) } catch { return NextResponse.json({ error: 'Replay options response exceeded the allowed size.' }, { status: 502 }) }
    let result: unknown
    try { result = JSON.parse(text) } catch { return NextResponse.json({ error: 'Forecast service returned an invalid response.' }, { status: 502 }) }
    if (!response.ok) {
      const detail = jsonSafe(result) && typeof result.detail === 'string' ? result.detail : ''
      if (response.status === 401) {
        return NextResponse.json({ error: 'Price forecasting service authentication failed.' }, { status: 503 })
      }
      if (response.status === 403) {
        return NextResponse.json({ error: 'Price forecasting service denied access.' }, { status: 403 })
      }
      if (response.status === 422) {
        return NextResponse.json({
          error: detail && ['unsupported_commodity', 'unsupported_market_series', 'ambiguous_market_identity'].includes(detail)
            ? detail
            : 'Historical replay is unavailable for this market series.',
        }, { status: 422 })
      }
      return NextResponse.json({ error: 'Price forecasting service endpoint is unavailable.' }, { status: 503 })
    }
    if (!jsonSafe(result) || !Array.isArray(result.dates) || result.dates.length > 180 || !result.dates.every(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))) return NextResponse.json({ error: 'Forecast service returned invalid replay options.' }, { status: 502 })
    replayOptionsCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, payload: result })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, s-maxage=300, stale-while-revalidate=600' } })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'AbortError'
    return NextResponse.json({ error: timedOut ? 'Forecast service timed out.' : 'Forecast service is unavailable.' }, { status: timedOut ? 504 : 503 })
  } finally { clearTimeout(timeout) }
}
