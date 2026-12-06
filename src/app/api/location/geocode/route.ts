import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { normalizeNominatimRecord } from '@/lib/geocoding/nominatim'

const cacheTtlMs = 24 * 60 * 60 * 1000
const rateWindowMs = 60 * 1000
const userRequestLimit = 20
const maxTrackedUsers = 5_000
const cache = new Map<string, { expiresAt: number; value: unknown }>()
const requestsByUser = new Map<string, number[]>()
let lastUpstreamRequestAt = 0
let upstreamQueue: Promise<void> = Promise.resolve()

function checkRateLimit(userId: string, now: number): number {
  const recent = (requestsByUser.get(userId) ?? [])
    .filter((timestamp) => now - timestamp < rateWindowMs)
  if (recent.length >= userRequestLimit) {
    requestsByUser.set(userId, recent)
    return Math.max(1, Math.ceil((recent[0] + rateWindowMs - now) / 1000))
  }
  if (requestsByUser.size >= maxTrackedUsers && !requestsByUser.has(userId)) {
    for (const [trackedUser, timestamps] of requestsByUser) {
      if (!timestamps.some((timestamp) => now - timestamp < rateWindowMs)) {
        requestsByUser.delete(trackedUser)
      }
    }
    if (requestsByUser.size >= maxTrackedUsers) {
      const oldest = requestsByUser.keys().next().value
      if (oldest) requestsByUser.delete(oldest)
    }
  }
  recent.push(now)
  requestsByUser.set(userId, recent)
  return 0
}

async function fetchNominatim(url: URL, origin: string): Promise<unknown> {
  const result = upstreamQueue.then(async () => {
    const delay = Math.max(0, 1100 - (Date.now() - lastUpstreamRequestAt))
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    lastUpstreamRequestAt = Date.now()
    const contact = process.env.NOMINATIM_CONTACT_EMAIL?.trim()
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'en',
        'User-Agent': `AgriBridge/1.0 (${origin}${contact ? `; contact=${contact}` : ''})`,
        Referer: origin,
      },
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`Nominatim returned HTTP ${response.status}`)
    return response.json() as Promise<unknown>
  })
  upstreamQueue = result.then(() => undefined, () => undefined)
  return result
}

function readCache(key: string): unknown | null {
  const cached = cache.get(key)
  if (!cached) return null
  if (cached.expiresAt <= Date.now()) {
    cache.delete(key)
    return null
  }
  return cached.value
}

function writeCache(key: string, value: unknown): void {
  if (cache.size >= 500) {
    const oldest = cache.keys().next().value
    if (oldest) cache.delete(oldest)
  }
  cache.set(key, { expiresAt: Date.now() + cacheTtlMs, value })
}

export async function GET(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
  if (!['farmer', 'buyer', 'admin'].includes(identity.role)) {
    return NextResponse.json({ error: 'Profile location access is forbidden.' }, { status: 403 })
  }

  const query = request.nextUrl.searchParams.get('q')?.trim() ?? ''
  const rawLat = request.nextUrl.searchParams.get('lat')
  const rawLng = request.nextUrl.searchParams.get('lon')
  const reverse = rawLat !== null || rawLng !== null
  if (reverse) {
    const lat = Number(rawLat)
    const lng = Number(rawLng)
    if (rawLat === null || rawLng === null || !Number.isFinite(lat) || lat < -90 || lat > 90
      || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return NextResponse.json({ error: 'Provide a valid latitude and longitude pair.' }, { status: 400 })
    }
    const key = `reverse:${lat.toFixed(5)},${lng.toFixed(5)}`
    const cached = readCache(key)
    if (cached !== null) return NextResponse.json(cached, { headers: { 'Cache-Control': 'private, max-age=3600' } })

    const retryAfter = checkRateLimit(identity.userId, Date.now())
    if (retryAfter) {
      return NextResponse.json(
        { error: 'Address lookup limit reached. Wait briefly and try again.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } },
      )
    }
    const url = new URL('https://nominatim.openstreetmap.org/reverse')
    url.searchParams.set('format', 'jsonv2')
    url.searchParams.set('addressdetails', '1')
    url.searchParams.set('lat', String(lat))
    url.searchParams.set('lon', String(lng))
    try {
      const record = normalizeNominatimRecord(await fetchNominatim(url, request.nextUrl.origin))
      if (!record) return NextResponse.json({ error: 'No address details were returned for this point.' }, { status: 404 })
      writeCache(key, record)
      return NextResponse.json(record, { headers: { 'Cache-Control': 'private, max-age=3600' } })
    } catch (error) {
      console.error('Nominatim reverse lookup failed:', error)
      return NextResponse.json({ error: 'Address lookup is temporarily unavailable.' }, { status: 502 })
    }
  }

  if (query.length < 3 || query.length > 200) {
    return NextResponse.json({ error: 'Search text must be between 3 and 200 characters.' }, { status: 400 })
  }
  const key = `search:${query.toLocaleLowerCase('en-IN')}`
  const cached = readCache(key)
  if (cached !== null) return NextResponse.json(cached, { headers: { 'Cache-Control': 'private, max-age=3600' } })

  const retryAfter = checkRateLimit(identity.userId, Date.now())
  if (retryAfter) {
    return NextResponse.json(
      { error: 'Address lookup limit reached. Wait briefly and try again.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    )
  }
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('addressdetails', '1')
  url.searchParams.set('limit', '5')
  url.searchParams.set('countrycodes', 'in')
  url.searchParams.set('q', query)
  try {
    const payload: unknown = await fetchNominatim(url, request.nextUrl.origin)
    if (!Array.isArray(payload)) throw new Error('Nominatim search returned an invalid response')
    const results = payload
      .map(normalizeNominatimRecord)
      .filter((result) => result !== null)
    writeCache(key, results)
    return NextResponse.json(results, { headers: { 'Cache-Control': 'private, max-age=3600' } })
  } catch (error) {
    console.error('Nominatim search failed:', error)
    return NextResponse.json({ error: 'Address search is temporarily unavailable.' }, { status: 502 })
  }
}
