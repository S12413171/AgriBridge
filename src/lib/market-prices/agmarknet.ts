import 'server-only'
import { createHash } from 'node:crypto'
import { z } from 'zod'

export const AGMARKNET_ENDPOINT = 'https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070'
export const COMMODITIES = ['Tomato', 'Onion', 'Potato', 'Brinjal', 'Capsicum', 'Bitter Gourd', 'Pointed Gourd', 'Carrot', 'Cabbage', 'Cauliflower'] as const
export const PAGE_SIZE = 500
export const MAX_PAGES_PER_COMMODITY = 20

const recordSchema = z.object({
  state: z.string().min(1), district: z.string().min(1), market: z.string().min(1), commodity: z.string().min(1),
  variety: z.string().nullish(), grade: z.string().nullish(), arrival_date: z.string().min(1),
  min_price: z.union([z.string(), z.number()]), max_price: z.union([z.string(), z.number()]), modal_price: z.union([z.string(), z.number()]),
}).passthrough()
const responseSchema = z.object({ records: z.array(z.unknown()), total: z.union([z.number(), z.string()]).optional() }).passthrough()
export type AgmarknetRecord = z.infer<typeof recordSchema>

export type AgmarknetFailureCategory =
  | 'dns_resolution_failure'
  | 'connection_timeout'
  | 'response_timeout'
  | 'tls_failure'
  | 'connection_reset_or_refused'
  | 'network_error'
  | 'http_forbidden'
  | 'http_rate_limited'
  | 'http_server_error'
  | 'http_status_failure'
  | 'invalid_json'
  | 'invalid_response'

export class AgmarknetRequestError extends Error {
  constructor(readonly category: AgmarknetFailureCategory, message: string, readonly status?: number) {
    super(message)
    this.name = 'AgmarknetRequestError'
  }
}

export function classifyAgmarknetError(error: unknown, phase: 'connection' | 'response' = 'connection'): AgmarknetFailureCategory {
  const pending: unknown[] = [error], seen = new Set<unknown>(), codes: string[] = [], messages: string[] = [], names: string[] = []
  while (pending.length) {
    const current = pending.pop()
    if (!current || (typeof current !== 'object' && typeof current !== 'function') || seen.has(current)) continue
    seen.add(current)
    const item = current as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown }
    if (typeof item.code === 'string') codes.push(item.code.toUpperCase())
    if (typeof item.message === 'string') messages.push(item.message.toLowerCase())
    if ('name' in item && typeof (item as { name?: unknown }).name === 'string') names.push((item as { name: string }).name)
    if (item.cause) pending.push(item.cause)
    if (Array.isArray(item.errors)) pending.push(...item.errors)
  }
  const codeText = codes.join(' '), messageText = messages.join(' ')
  if (/ENOTFOUND|EAI_AGAIN|EAI_FAIL|ESERVFAIL|DNS/.test(codeText) || /getaddrinfo|dns resolution|name resolution/.test(messageText)) return 'dns_resolution_failure'
  if (/TLS|CERT|SSL|ERR_SSL|ERR_TLS/.test(codeText) || /certificate|tls handshake|ssl handshake/.test(messageText)) return 'tls_failure'
  if (/UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|RESPONSE_TIMEOUT/.test(codeText)) return 'response_timeout'
  if (/UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|TIMEDOUT/.test(codeText)) return phase === 'response' ? 'response_timeout' : 'connection_timeout'
  if (/ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_SOCKET/.test(codeText) || /connection reset|connection refused|socket hang up/.test(messageText)) return 'connection_reset_or_refused'
  if (names.some((name) => name === 'AbortError' || name === 'TimeoutError')) return phase === 'response' ? 'response_timeout' : 'connection_timeout'
  return 'network_error'
}

export function classifyAgmarknetHttpStatus(status: number): AgmarknetFailureCategory {
  if (status === 403) return 'http_forbidden'
  if (status === 429) return 'http_rate_limited'
  if (status >= 500) return 'http_server_error'
  return 'http_status_failure'
}

export function isValidAgmarknetResponse(value: unknown): boolean {
  return responseSchema.safeParse(value).success
}

function failureMessage(category: AgmarknetFailureCategory, status?: number) {
  if (status !== undefined) return `AGMARKNET request failed (HTTP ${status}; ${category}).`
  if (category === 'invalid_json') return 'AGMARKNET returned invalid JSON.'
  if (category === 'invalid_response') return 'AGMARKNET returned an invalid response.'
  return `AGMARKNET request failed (${category}).`
}

export function normalizeText(value: string) { return value.trim().replace(/\s+/g, ' ') }
const districtAliases: Record<string, string> = {
  sholapur: 'Solapur', solapur: 'Solapur', nasik: 'Nashik', nashik: 'Nashik', ahmednagar: 'Ahilyanagar', ahilyanagar: 'Ahilyanagar',
  amarawati: 'Amravati', amrawati: 'Amravati', amravati: 'Amravati', jalana: 'Jalna', jalna: 'Jalna', vashim: 'Washim', washim: 'Washim',
  'chattrapati sambhajinagar': 'Chhatrapati Sambhajinagar', 'chhatrapati sambhajinagar': 'Chhatrapati Sambhajinagar',
  'dharashiv (usmanabad)': 'Dharashiv', dharashiv: 'Dharashiv',
}
function commodityKey(value: string) {
  return normalizeText(value).toLowerCase().replace(/\s*\(\s*/g, '(').replace(/\s*\)\s*/g, ')')
}
const commodityAliases = new Map<string, string>(COMMODITIES.map((name) => [commodityKey(name), name]))
commodityAliases.set('pointed gourd(parval)', 'Pointed Gourd')
const excludedCommodities = new Map<string, string>([
  ['onion green', 'Onion Green'], ['green onion', 'Green Onion'], ['sweet potato', 'Sweet Potato'],
  ['bottle gourd', 'Bottle Gourd'], ['little gourd(kundru)', 'Little gourd(Kundru)'], ['chilly capsicum', 'Chilly Capsicum'],
])
export function normalizeDistrict(value: string) { const clean = normalizeText(value); return districtAliases[clean.toLowerCase()] ?? clean }
export function normalizeCommodity(value: string) {
  const clean = normalizeText(value), key = commodityKey(clean)
  return commodityAliases.get(key) ?? excludedCommodities.get(key) ?? clean
}
export function normalizeMarketKey(value: string) {
  return normalizeText(value).toLowerCase().replace(/^apmc\s+/, '').replace(/\s+apmc$/, '').replace(/\s*\(\s*/g, '(').replace(/\s*\)\s*/g, ')').trim()
}
export function parseArrivalDate(value: string): string | null {
  const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value.trim())
  if (!match) return null
  const [, d, m, y] = match; const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)))
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null
}
function validPrice(value: string | number) {
  const parsed = typeof value === 'number' ? value : Number(value.trim().replace(/,/g, ''))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}
export type RejectionReason = 'unsupported_commodity_alias' | 'invalid_reporting_date' | 'invalid_or_missing_prices' | 'incorrect_price_ordering' | 'missing_market_identity' | 'invalid_state_or_district' | 'conflicting_source_identity' | 'other_schema_validation'
export type ExclusionReason = 'commodity_mismatch' | 'excluded_other_commodity'
type RecordInspection = { row: NonNullable<ReturnType<typeof normalizeRecord>>; reason: null; excluded: false }
  | { row: null; reason: RejectionReason; excluded: false }
  | { row: null; exclusionReason: ExclusionReason; excluded: true }

function publicRecordSample(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { value_type: Array.isArray(raw) ? 'array' : typeof raw }
  const source = raw as Record<string, unknown>
  const fields = ['state', 'district', 'market', 'commodity', 'variety', 'grade', 'arrival_date', 'min_price', 'max_price', 'modal_price'] as const
  return Object.fromEntries(fields.filter((field) => source[field] === null || ['string', 'number', 'boolean'].includes(typeof source[field]))
    .map((field) => [field, typeof source[field] === 'string' ? source[field].slice(0, 120) : source[field]]))
}

export function inspectRecord(raw: unknown, expectedCommodity?: string): RecordInspection {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { row: null, reason: 'other_schema_validation', excluded: false }
  const source = raw as Record<string, unknown>
  if (typeof source.commodity !== 'string' || !source.commodity.trim()) return { row: null, reason: 'other_schema_validation', excluded: false }
  const normalizedCommodity = normalizeCommodity(source.commodity)
  const isSupported = COMMODITIES.includes(normalizedCommodity as typeof COMMODITIES[number])
  if (expectedCommodity && normalizedCommodity !== expectedCommodity) {
    if (isSupported) return { row: null, exclusionReason: 'commodity_mismatch', excluded: true }
    if (excludedCommodities.has(commodityKey(normalizedCommodity))) return { row: null, exclusionReason: 'excluded_other_commodity', excluded: true }
    return { row: null, reason: 'unsupported_commodity_alias', excluded: false }
  }
  if (!isSupported) {
    if (excludedCommodities.has(commodityKey(normalizedCommodity))) return { row: null, exclusionReason: 'excluded_other_commodity', excluded: true }
    return { row: null, reason: 'unsupported_commodity_alias', excluded: false }
  }
  if (typeof source.market !== 'string' || !source.market.trim()) return { row: null, reason: 'missing_market_identity', excluded: false }
  if (typeof source.state !== 'string' || !source.state.trim() || typeof source.district !== 'string' || !source.district.trim()
    || normalizeText(source.state).toLowerCase() !== 'maharashtra') return { row: null, reason: 'invalid_state_or_district', excluded: false }
  if (typeof source.arrival_date !== 'string' || !parseArrivalDate(source.arrival_date)) return { row: null, reason: 'invalid_reporting_date', excluded: false }
  const prices = [source.min_price, source.max_price, source.modal_price]
  if (prices.some((price) => typeof price !== 'string' && typeof price !== 'number')
    || prices.some((price) => validPrice(price as string | number) === null)) return { row: null, reason: 'invalid_or_missing_prices', excluded: false }
  const [min, max, modal] = prices.map((price) => validPrice(price as string | number) as number)
  if (min > max || modal < min || modal > max) return { row: null, reason: 'incorrect_price_ordering', excluded: false }
  const parsed = recordSchema.safeParse(source)
  if (!parsed.success) return { row: null, reason: 'other_schema_validation', excluded: false }
  const normalized = normalizeRecord(parsed.data)
  if (!normalized) return { row: null, reason: 'other_schema_validation', excluded: false }
  return { row: normalized, reason: null, excluded: false }
}

export function rawCommodityNameFrequency(records: readonly unknown[]) {
  const counts = new Map<string, number>()
  let missingOrNonString = 0
  for (const raw of records) {
    const name = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).commodity : undefined
    if (typeof name !== 'string') { missingOrNonString++; continue }
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return {
    source_name_counts: [...counts.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([source_name, count]) => ({ source_name, count })),
    missing_or_non_string_count: missingOrNonString,
  }
}

export function normalizeRecord(raw: unknown) {
  const parsed = recordSchema.safeParse(raw)
  if (!parsed.success) return null
  const r = parsed.data; const min = validPrice(r.min_price), max = validPrice(r.max_price), modal = validPrice(r.modal_price)
  const reportingDate = parseArrivalDate(r.arrival_date)
  if (!reportingDate || min === null || max === null || modal === null || min > max || modal < min || modal > max) return null
  const state = normalizeText(r.state), district = normalizeDistrict(r.district), market = normalizeText(r.market), commodity = normalizeCommodity(r.commodity)
  if (state.toLowerCase() !== 'maharashtra' || !COMMODITIES.includes(commodity as typeof COMMODITIES[number])) return null
  return {
    source: 'data.gov.in:9ef84268-d588-465a-a308-a864a43d0070', original_state: r.state, original_district: r.district, original_market: r.market,
    original_commodity: r.commodity, state, district, market, market_key: normalizeMarketKey(market), commodity,
    original_variety: r.variety ?? null, original_grade: r.grade ?? null, original_arrival_date: r.arrival_date, source_payload: r,
    variety: r.variety ? normalizeText(r.variety) : null, grade: r.grade ? normalizeText(r.grade) : null, reporting_date: reportingDate,
    min_price: min, max_price: max, modal_price: modal, price_unit: 'unverified' as const,
  }
}
export function sourceIdentity(row: NonNullable<ReturnType<typeof normalizeRecord>>) {
  const identity = [row.source, row.original_state, row.original_district, row.original_market, row.commodity, row.original_variety, row.original_grade, row.reporting_date]
  return createHash('sha256').update(JSON.stringify(identity), 'utf8').digest('hex')
}
export function deduplicateRecords(records: readonly unknown[], expectedCommodity?: string, sampleLimit = 5) {
  const unique = new Map<string, { row: NonNullable<ReturnType<typeof normalizeRecord>>; count: number; conflicting: boolean }>()
  let rejected = 0, duplicates = 0, conflicts = 0
  let excluded = 0
  const reasonCounts: Partial<Record<RejectionReason, number>> = {}
  const exclusionCounts: Partial<Record<ExclusionReason, number>> = {}
  const rejectedSamples: Partial<Record<RejectionReason, Array<Record<string, unknown>>>> = {}
  const excludedSamples: Partial<Record<ExclusionReason, Array<Record<string, unknown>>>> = {}
  for (const raw of records) {
    const inspection = inspectRecord(raw, expectedCommodity)
    if (!inspection.row) {
      if (inspection.excluded) {
        excluded++
        exclusionCounts[inspection.exclusionReason] = (exclusionCounts[inspection.exclusionReason] ?? 0) + 1
        const samples = excludedSamples[inspection.exclusionReason] ?? (excludedSamples[inspection.exclusionReason] = [])
        if (samples.length < sampleLimit) samples.push(publicRecordSample(raw))
        continue
      }
      rejected++
      reasonCounts[inspection.reason] = (reasonCounts[inspection.reason] ?? 0) + 1
      const samples = rejectedSamples[inspection.reason] ?? (rejectedSamples[inspection.reason] = [])
      if (samples.length < sampleLimit) samples.push(publicRecordSample(raw))
      continue
    }
    const row = inspection.row
    const key = sourceIdentity(row), existing = unique.get(key)
    if (!existing) { unique.set(key, { row, count: 1, conflicting: false }); continue }
    existing.count++
    if (existing.row.min_price !== row.min_price || existing.row.max_price !== row.max_price || existing.row.modal_price !== row.modal_price) existing.conflicting = true
  }
  const rows = []
  for (const value of unique.values()) {
    if (value.conflicting) {
      conflicts += value.count; rejected += value.count
      reasonCounts.conflicting_source_identity = (reasonCounts.conflicting_source_identity ?? 0) + value.count
      const samples = rejectedSamples.conflicting_source_identity ?? (rejectedSamples.conflicting_source_identity = [])
      for (const conflictRow of records.filter((raw) => {
        const inspection = inspectRecord(raw, expectedCommodity)
        return inspection.row !== null && sourceIdentity(inspection.row) === sourceIdentity(value.row)
      }).slice(0, Math.max(0, sampleLimit - samples.length))) samples.push(publicRecordSample(conflictRow))
    }
    else { rows.push(value.row); duplicates += value.count - 1 }
  }
  return { rows, rejected, excluded, duplicates, conflicts, reasonCounts, exclusionCounts, rejectedSamples, excludedSamples }
}
export function observationAgeDays(reportingDate: string, todayIST: string) {
  return Math.floor((Date.parse(`${todayIST}T00:00:00Z`) - Date.parse(`${reportingDate}T00:00:00Z`)) / 86400000)
}
export function observationFreshness(reportingDate: string, todayIST: string) {
  const ageDays = observationAgeDays(reportingDate, todayIST)
  if (ageDays === 0) return 'reported_today'
  if (ageDays > 0 && ageDays <= 3) return 'recent_report'
  if (ageDays < 0) return 'future_report'
  return 'stale_report'
}

export async function fetchCommodity(commodity: string, options: { fetchImpl?: typeof fetch; pageSize?: number; maxPages?: number; deadlineAt?: number } = {}) {
  const apiKey = process.env.AGMARKNET_API_KEY
  if (!apiKey) throw new Error('AGMARKNET_API_KEY is not configured.')
  const fetchImpl = options.fetchImpl ?? fetch, pageSize = options.pageSize ?? PAGE_SIZE, maxPages = options.maxPages ?? MAX_PAGES_PER_COMMODITY
  const records: unknown[] = []; let pages = 0; let total: number | null = null; let lastPageSize = 0, totalMismatch = false
  const partialFailure = (error: string, errorCategory: AgmarknetFailureCategory | null = null) => ({ records, pages, total, missingRecords: total === null ? null : Math.max(0, total - records.length), truncated: true, error, errorCategory })
  for (let page = 0; page < maxPages; page++) {
    const remainingMs = options.deadlineAt === undefined ? Number.POSITIVE_INFINITY : options.deadlineAt - Date.now()
    if (remainingMs <= 0) {
      if (!pages) throw new Error('Synchronization execution deadline reached.')
      return partialFailure('Synchronization execution deadline reached after earlier pages.')
    }
    const url = new URL(AGMARKNET_ENDPOINT)
    url.searchParams.set('api-key', apiKey); url.searchParams.set('format', 'json'); url.searchParams.set('offset', String(page * pageSize)); url.searchParams.set('limit', String(pageSize))
    url.searchParams.set('filters[state]', 'Maharashtra'); url.searchParams.set('filters[commodity]', commodity)
    let response: Response | undefined, requestTimer: ReturnType<typeof setTimeout> | undefined, responseSignal: AbortSignal | undefined
    let lastFailure: AgmarknetRequestError | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = options.deadlineAt === undefined ? Number.POSITIVE_INFINITY : options.deadlineAt - Date.now()
      if (remaining <= 0) {
        if (!pages) throw new Error('Synchronization execution deadline reached.')
        return partialFailure('Synchronization execution deadline reached after earlier pages.')
      }
      const controller = new AbortController()
      let requestTimedOut = false
      const requestStartedAt = Date.now()
      requestTimer = setTimeout(() => { requestTimedOut = true; controller.abort() }, Math.min(15000, remaining))
      try {
        response = await fetchImpl(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
        clearTimeout(requestTimer); requestTimer = undefined
        if (response.ok) {
          responseSignal = controller.signal
          const responseBudget = Math.min(15000, remaining) - (Date.now() - requestStartedAt)
          requestTimer = setTimeout(() => controller.abort(), Math.max(1, responseBudget))
          break
        }
        lastFailure = new AgmarknetRequestError(classifyAgmarknetHttpStatus(response.status), failureMessage(classifyAgmarknetHttpStatus(response.status), response.status), response.status)
        if (response.status < 500 && response.status !== 429) break
      } catch (error) {
        clearTimeout(requestTimer); requestTimer = undefined
        const category = requestTimedOut ? 'connection_timeout' : classifyAgmarknetError(error)
        lastFailure = new AgmarknetRequestError(category, failureMessage(category))
      }
      if (attempt < 2) {
        const delay = Math.min(250 * (2 ** attempt), options.deadlineAt === undefined ? Number.POSITIVE_INFINITY : Math.max(0, options.deadlineAt - Date.now()))
        if (delay <= 0) {
          if (!pages) throw new Error('Synchronization execution deadline reached.')
          return partialFailure('Synchronization execution deadline reached after earlier pages.')
        }
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
    }
    if (!response?.ok) {
      if (requestTimer) clearTimeout(requestTimer)
      const failure = lastFailure ?? new AgmarknetRequestError('network_error', failureMessage('network_error'))
      if (!pages) throw failure
      return partialFailure(failure.message, failure.category)
    }
    let json: unknown
    try {
      json = await response.json()
    } catch (error) {
      const category = responseSignal?.aborted ? 'response_timeout' : error instanceof SyntaxError ? 'invalid_json' : classifyAgmarknetError(error, 'response')
      const message = failureMessage(category)
      if (!pages) throw new AgmarknetRequestError(category, message)
      return partialFailure(`${message} Earlier pages were retained.`, category)
    } finally { if (requestTimer) clearTimeout(requestTimer) }
    const body = responseSchema.safeParse(json)
    if (!body.success) {
      const category = 'invalid_response'
      const message = failureMessage(category)
      if (!pages) throw new AgmarknetRequestError(category, message)
      return partialFailure(`${message} Earlier pages were retained.`, category)
    }
    pages++; lastPageSize = body.data.records.length; records.push(...body.data.records)
    const rawTotal = body.data.total
    const parsedTotal = typeof rawTotal === 'string' && !rawTotal.trim() ? Number.NaN : Number(rawTotal)
    if (Number.isSafeInteger(parsedTotal) && parsedTotal >= 0) total = parsedTotal
    if (total !== null && records.length > total) totalMismatch = true
    if (!body.data.records.length || (total === null && body.data.records.length < pageSize) || (total !== null && records.length >= total)) break
  }
  const truncated = totalMismatch || (total === null
    ? pages === maxPages && lastPageSize === pageSize
    : records.length < total)
  return { records, pages, total, missingRecords: total === null ? null : Math.max(0, total - records.length), truncated, error: totalMismatch ? 'AGMARKNET total was smaller than the returned record count.' : null, errorCategory: null }
}
