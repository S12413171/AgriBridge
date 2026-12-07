import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'

const requestSchema = {
  maxProductNameLength: 100,
  maxRegionLength: 100,
  maxForecastDays: 365,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isForecastResponse(value: unknown, forecastDays: number): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  const predictions = value.predicted_demand
  const dates = value.forecast_dates
  return typeof value.current_demand === 'number'
    && Number.isFinite(value.current_demand)
    && value.current_demand >= 0
    && Array.isArray(predictions)
    && predictions.length === forecastDays
    && predictions.every((item) => typeof item === 'number' && Number.isFinite(item) && item >= 0)
    && Array.isArray(dates)
    && dates.length === forecastDays
    && dates.every((item) => typeof item === 'string')
    && ['stable', 'increasing', 'decreasing'].includes(String(value.trend))
    && (value.confidence_level === null
      || (typeof value.confidence_level === 'number'
        && Number.isFinite(value.confidence_level)
        && value.confidence_level >= 0
        && value.confidence_level <= 100))
    && Array.isArray(value.recommendations)
    && value.recommendations.every((item) => typeof item === 'string')
    && isRecord(value.model_info)
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity().catch(() => null)
  if (!identity) return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'A valid JSON forecast request is required.' }, { status: 400 })
  }

  if (!isRecord(body)
    || typeof body.product_name !== 'string'
    || !body.product_name.trim()
    || body.product_name.trim().length > requestSchema.maxProductNameLength
    || (body.region !== undefined && body.region !== null
      && (typeof body.region !== 'string' || body.region.length > requestSchema.maxRegionLength))
    || (body.forecast_days !== undefined
      && (!Number.isSafeInteger(body.forecast_days)
        || Number(body.forecast_days) < 1
        || Number(body.forecast_days) > requestSchema.maxForecastDays))) {
    return NextResponse.json(
      { error: 'product_name, region, or forecast_days is invalid.' },
      { status: 400 },
    )
  }

  const serviceUrl = process.env.DEMAND_FORECASTING_SERVICE_URL
  const serviceToken = process.env.DEMAND_FORECASTING_SERVICE_TOKEN
  if (!serviceUrl || !serviceToken || serviceToken.length < 32) {
    return NextResponse.json(
      { error: 'Demand forecasting is unavailable because its service is not configured.' },
      { status: 503 },
    )
  }

  const forecastDays = body.forecast_days === undefined ? 7 : Number(body.forecast_days)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)

  try {
    const response = await fetch(`${serviceUrl.replace(/\/+$/, '')}/forecast`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Service-Token': serviceToken,
      },
      body: JSON.stringify({ ...body, forecast_days: forecastDays }),
      signal: controller.signal,
      cache: 'no-store',
    })

    if (!response.ok) {
      console.error('Demand forecasting service returned an unsuccessful response', {
        status: response.status,
      })
      return NextResponse.json(
        { error: 'Demand forecasting is temporarily unavailable.' },
        { status: response.status >= 500 ? 503 : 502 },
      )
    }

    const result: unknown = await response.json()
    if (!isForecastResponse(result, forecastDays)) {
      console.error('Demand forecasting service returned an invalid response shape.')
      return NextResponse.json(
        { error: 'Demand forecasting returned an invalid response.' },
        { status: 502 },
      )
    }

    if (isRecord(result.model_info) && result.model_info.demo_mode === true) {
      return NextResponse.json(
        { error: 'Demand forecasting is unavailable because the configured service returns illustrative demo data.' },
        { status: 503 },
      )
    }

    return NextResponse.json(result)
  } catch (error: unknown) {
    const timedOut = error instanceof Error && error.name === 'AbortError'
    console.error('Demand forecasting service request failed:', {
      message: timedOut ? 'Request timed out' : error instanceof Error ? error.message : 'Unknown service error',
    })
    return NextResponse.json(
      { error: timedOut ? 'Demand forecasting timed out.' : 'Demand forecasting service is unavailable.' },
      { status: timedOut ? 504 : 503 },
    )
  } finally {
    clearTimeout(timeout)
  }
}
