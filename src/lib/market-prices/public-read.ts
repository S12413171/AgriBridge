import 'server-only'

export type PublicReadFailureCategory =
  | 'timeout'
  | 'network'
  | 'rate_limited'
  | 'upstream_5xx'
  | 'authorization'
  | 'permission'
  | 'validation'
  | 'upstream_4xx'
  | 'database'
  | 'unknown'

export class PublicMarketPriceReadError extends Error {
  readonly category: PublicReadFailureCategory
  readonly status: number | null
  readonly attempts: number
  readonly timedOut: boolean
  readonly retryable: boolean

  constructor(
    category: PublicReadFailureCategory,
    status: number | null,
    attempts: number,
    timedOut: boolean,
    retryable: boolean,
  ) {
    super(`Public market-price read failed (${category}).`)
    this.name = 'PublicMarketPriceReadError'
    this.category = category
    this.status = status
    this.attempts = attempts
    this.timedOut = timedOut
    this.retryable = retryable
  }
}

type ErrorDetails = { code?: string; message?: string; name?: string; status?: number }

function detailsOf(value: unknown): ErrorDetails {
  if (!value || typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  return {
    code: typeof record.code === 'string' ? record.code : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
    name: typeof record.name === 'string' ? record.name : undefined,
    status: typeof record.status === 'number' ? record.status : undefined,
  }
}

function classifyFailure(value: unknown, upstreamStatus: number | null, attempts: number) {
  const details = detailsOf(value)
  const status = upstreamStatus ?? details.status ?? null
  const code = details.code ?? ''
  const text = `${details.name ?? ''} ${details.message ?? ''}`
  const timedOut = details.name === 'TimeoutError'
    || details.name === 'AbortError'
    || /timed?\s*out|timeout|etimedout/i.test(text)
    || status === 408

  let category: PublicReadFailureCategory
  if (code === '42501' || status === 403) category = 'permission'
  else if (status === 401 || code.startsWith('28')) category = 'authorization'
  else if (code.startsWith('22') || code.startsWith('23') || code.startsWith('42') || status === 400 || status === 422) category = 'validation'
  else if (timedOut) category = 'timeout'
  else if (status === 429) category = 'rate_limited'
  else if (status !== null && status >= 500) category = 'upstream_5xx'
  else if (status !== null && status >= 400) category = 'upstream_4xx'
  else if (
    code.startsWith('08')
    || code.startsWith('53')
    || code === 'PGRST000'
    || code === 'PGRST001'
    || value instanceof TypeError
    || /fetch failed|network|econnreset|econnrefused|eai_again|socket hang up|connection/i.test(text)
  ) category = 'network'
  else if (code || details.message) category = 'database'
  else category = 'unknown'

  const retryable = category === 'timeout'
    || category === 'network'
    || category === 'rate_limited'
    || (category === 'upstream_5xx' && status !== null && [500, 502, 503, 504].includes(status))

  return new PublicMarketPriceReadError(category, status, attempts, timedOut, retryable)
}

const MAX_ATTEMPTS = 3
const RETRY_BASE_DELAY_MS = 100

export async function retryPublicMarketPriceRead<T>(
  operation: () => Promise<{ data: T; error: unknown }>,
  getUpstreamStatus: () => number | null,
  sleep: (milliseconds: number) => Promise<void> = milliseconds =>
    new Promise(resolve => setTimeout(resolve, milliseconds)),
  onRetry: (failure: PublicMarketPriceReadError) => void = () => {},
) {
  let lastFailure: PublicMarketPriceReadError | undefined

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const result = await operation()
      if (result.error) {
        throw classifyFailure(result.error, getUpstreamStatus(), attempt)
      }
      return { data: result.data, attempts: attempt, retries: attempt - 1 }
    } catch (error) {
      const failure = error instanceof PublicMarketPriceReadError
        ? error
        : classifyFailure(error, getUpstreamStatus(), attempt)
      lastFailure = failure
      if (!failure.retryable || attempt === MAX_ATTEMPTS) throw failure
      onRetry(failure)
      await sleep(RETRY_BASE_DELAY_MS * (2 ** (attempt - 1)))
    }
  }

  throw lastFailure ?? new PublicMarketPriceReadError('unknown', null, MAX_ATTEMPTS, false, false)
}

type CacheEntry<T> = { value: T; storedAt: number }
export type PublicReadCacheResult<T> = {
  value: T
  cacheStatus: 'miss' | 'hit' | 'coalesced' | 'stale'
  storedAt: number
  ageMs: number
}

const CACHE_TTL_MS = 30_000
const MAX_STALE_AGE_MS = 5 * 60_000
const MAX_CACHE_ENTRIES = 64
const responseCache = new Map<string, CacheEntry<unknown>>()
const inFlightReads = new Map<string, Promise<CacheEntry<unknown>>>()

function cacheEntry<T>(key: string, now: () => number) {
  const entry = responseCache.get(key) as CacheEntry<T> | undefined
  if (!entry) return undefined
  if (now() - entry.storedAt > MAX_STALE_AGE_MS) {
    responseCache.delete(key)
    return undefined
  }
  responseCache.delete(key)
  responseCache.set(key, entry)
  return entry
}

function storeCache<T>(key: string, entry: CacheEntry<T>) {
  responseCache.delete(key)
  responseCache.set(key, entry)
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value
    if (oldestKey === undefined) break
    responseCache.delete(oldestKey)
  }
}

export async function getCachedPublicMarketPriceRead<T>(
  key: string,
  loader: () => Promise<T>,
  shouldUseStale: (error: unknown) => boolean,
  now: () => number = Date.now,
): Promise<PublicReadCacheResult<T>> {
  const startedAt = now()
  const previous = cacheEntry<T>(key, now)
  if (previous && startedAt - previous.storedAt <= CACHE_TTL_MS) {
    return { value: previous.value, cacheStatus: 'hit', storedAt: previous.storedAt, ageMs: startedAt - previous.storedAt }
  }

  let request = inFlightReads.get(key) as Promise<CacheEntry<T>> | undefined
  const coalesced = Boolean(request)
  if (!request) {
    request = loader().then(value => {
      const entry = { value, storedAt: now() }
      storeCache(key, entry)
      return entry
    })
    inFlightReads.set(key, request)
    void request.then(
      () => { if (inFlightReads.get(key) === request) inFlightReads.delete(key) },
      () => { if (inFlightReads.get(key) === request) inFlightReads.delete(key) },
    )
  }

  try {
    const entry = await request
    return {
      value: entry.value,
      cacheStatus: coalesced ? 'coalesced' : 'miss',
      storedAt: entry.storedAt,
      ageMs: Math.max(0, now() - entry.storedAt),
    }
  } catch (error) {
    if (previous && shouldUseStale(error)) {
      return { value: previous.value, cacheStatus: 'stale', storedAt: previous.storedAt, ageMs: now() - previous.storedAt }
    }
    throw error
  }
}
