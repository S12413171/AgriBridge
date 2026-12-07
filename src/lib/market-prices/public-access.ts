import 'server-only'

type WindowEntry = { startedAt: number; count: number }
const windows = new Map<string, WindowEntry>()
const MAX_RATE_KEYS = 10_000
let activeForecasts = 0
const MAX_ACTIVE_FORECASTS = 6

export function checkPublicRateLimit(request: Request, operation: 'read' | 'forecast' | 'replay-options') {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const ip = request.headers.get('x-real-ip')?.trim() || forwarded || 'unknown'
  const now = Date.now()
  const limit = operation === 'read' ? 120 : operation === 'replay-options' ? 60 : 20
  const windowMs = 60_000
  const key = `${operation}:${ip.slice(0, 100)}`
  let entry = windows.get(key)
  if (!entry || now - entry.startedAt >= windowMs) {
    entry = { startedAt: now, count: 0 }
    windows.set(key, entry)
  }
  entry.count += 1
  if (windows.size > MAX_RATE_KEYS) {
    for (const [candidate, value] of windows) if (now - value.startedAt >= windowMs) windows.delete(candidate)
    while (windows.size > MAX_RATE_KEYS) windows.delete(windows.keys().next().value as string)
  }
  if (entry.count <= limit) return null
  const retryAfter = Math.max(1, Math.ceil((windowMs - (now - entry.startedAt)) / 1000))
  return Response.json({ error: 'Too many public market intelligence requests. Please retry shortly.' }, {
    status: 429,
    headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' },
  })
}

export function acquireForecastSlot() {
  if (activeForecasts >= MAX_ACTIVE_FORECASTS) return null
  activeForecasts += 1
  let released = false
  return () => {
    if (released) return
    released = true
    activeForecasts = Math.max(0, activeForecasts - 1)
  }
}
