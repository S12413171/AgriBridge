import type { OrderRouteEstimate } from './route'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRouteCoordinate(value: unknown): boolean {
  if (!isRecord(value)) return false
  return typeof value.lat === 'number' && Number.isFinite(value.lat) && value.lat >= -90 && value.lat <= 90
    && typeof value.lng === 'number' && Number.isFinite(value.lng) && value.lng >= -180 && value.lng <= 180
}

function isRouteStop(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.location) || !isRouteCoordinate(value.location)) return false
  if (typeof value.sequence !== 'number' || !Number.isFinite(value.sequence)) return false
  if (!['pickup', 'delivery', 'verification'].includes(String(value.type))) return false
  if (!Array.isArray(value.products)) return false
  return value.products.every((product) =>
    isRecord(product)
    && typeof product.product_name === 'string'
    && typeof product.quantity === 'number'
    && Number.isFinite(product.quantity)
    && typeof product.unit === 'string',
  )
}

export function isSavedHistoricalRoute(value: unknown): value is OrderRouteEstimate {
  if (!isRecord(value)) return false
  const record = value
  return typeof record.order_id === 'string'
    && typeof record.order_reference === 'string'
    && typeof record.estimated_duration_minutes === 'number'
    && Number.isFinite(record.estimated_duration_minutes)
    && record.estimated_duration_minutes >= 0
    && typeof record.total_distance_km === 'number'
    && Number.isFinite(record.total_distance_km)
    && record.total_distance_km >= 0
    && Array.isArray(record.stops)
    && record.stops.every(isRouteStop)
    && (record.route_geometry === null
      || (Array.isArray(record.route_geometry) && record.route_geometry.every(isRouteCoordinate)))
    && record.historical === true
}

export async function fetchSavedHistoricalRoute(
  orderId: string,
  fetcher: typeof fetch = fetch,
): Promise<{ route: OrderRouteEstimate | null; error: unknown | null }> {
  try {
    const response = await fetcher(
      `/api/ai/route-optimization?order_id=${encodeURIComponent(orderId)}`,
      { cache: 'no-store' },
    )
    const payload: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const message = typeof payload === 'object' && payload !== null
        && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : 'Historical route request failed.'
      return { route: null, error: new Error(message) }
    }
    return {
      route: isSavedHistoricalRoute(payload) ? payload : null,
      error: null,
    }
  } catch (error) {
    return { route: null, error }
  }
}
