import 'server-only'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { AgmarknetRequestError, COMMODITIES, deduplicateRecords, fetchCommodity, rawCommodityNameFrequency, sourceIdentity } from './agmarknet'
import { withMarketPriceLease, type MarketPriceLeaseStore } from './lease'
import { validateMarketPriceWriteTarget } from './hosted-safety'

const SOURCE = 'data.gov.in:9ef84268-d588-465a-a308-a864a43d0070'
export const SYNC_EXECUTION_TIMEOUT_MS = 4 * 60 * 60 * 1000

export type MarketPriceSyncStore = MarketPriceLeaseStore & {
  createRun(owner: string, commodity: string): Promise<string>
  ingest(owner: string, rows: Array<Record<string, unknown>>): Promise<{ inserted: number; updated: number; unchanged: number }>
  finalize(owner: string, runId: string, status: 'succeeded' | 'partial' | 'failed', summary: Record<string, unknown>, error: string | null): Promise<void>
}

function createSupabaseStore(): MarketPriceSyncStore {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) throw new Error('Supabase server configuration is incomplete.')
  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(20000) }) },
  })
  const call = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await admin.rpc(name, args)
    if (error) throw new Error(`Market price database operation failed (${error.code}).`)
    return data
  }
  return {
    acquire: async (owner, ttl) => Boolean(await call('acquire_market_price_sync_lease', { p_owner: owner, p_ttl_seconds: ttl })),
    renew: async (owner, ttl) => Boolean(await call('renew_market_price_sync_lease', { p_owner: owner, p_ttl_seconds: ttl })),
    release: async (owner) => Boolean(await call('release_market_price_sync_lease', { p_owner: owner })),
    createRun: async (owner, commodity) => {
      const data = await call('create_market_price_sync_run', { p_owner: owner, p_commodity: commodity })
      if (typeof data !== 'string') throw new Error('Unable to create synchronization run.')
      return data
    },
    ingest: async (owner, rows) => {
      const data = await call('ingest_market_price_observations', { p_owner: owner, p_rows: rows })
      const counts = Array.isArray(data) ? data[0] : data
      if (!counts) throw new Error('Database returned no ingestion counts.')
      return { inserted: Number(counts.inserted_count), updated: Number(counts.updated_count), unchanged: Number(counts.unchanged_count) }
    },
    finalize: async (owner, runId, status, summary, error) => {
      const data = await call('finalize_market_price_sync_run', { p_owner: owner, p_run: runId, p_status: status, p_summary: summary, p_error: error })
      if (!data) throw new Error('Synchronization run could not be finalized.')
    },
  }
}

function safeError(error: unknown) {
  let message = error instanceof Error ? error.message : 'Synchronization failed.'
  for (const secret of [process.env.AGMARKNET_API_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY]) {
    if (secret) message = message.replaceAll(secret, '[redacted]')
  }
  return message.replace(/https?:\/\/\S+/gi, '[url]').replace(/[\r\n\t]+/g, ' ').slice(0, 240) || 'Synchronization failed.'
}

export async function synchronizeMarketPrices(options: {
  dryRun?: boolean
  diagnostics?: boolean
  commodities?: readonly string[]
  fetcher?: typeof fetchCommodity
  store?: MarketPriceSyncStore
  owner?: string
  deadlineMs?: number
} = {}) {
  const dryRun = Boolean(options.dryRun)
  if (!dryRun) validateMarketPriceWriteTarget()
  const store = dryRun ? null : options.store ?? createSupabaseStore()
  const owner = options.owner ?? randomUUID()
  const deadlineAt = Date.now() + (options.deadlineMs ?? SYNC_EXECUTION_TIMEOUT_MS)
  const results: Array<Record<string, unknown>> = []

  const execute = async (assertOwned: () => void) => {
    for (const commodity of options.commodities ?? COMMODITIES) {
      const result: Record<string, unknown> = {
        commodity, status: 'running', request_status: 'not_started', fetched: 0, expected: null, missing: null, accepted: 0, rejected: 0, excluded_other_commodity: 0, conflicts: 0,
        inserted: 0, updated: 0, unchanged: 0, duplicates: 0, pages: 0, truncated: false, request_error_category: null, error: null,
      }
      let runId: string | null = null
      let requestStarted = false
      try {
        assertOwned()
        if (store) runId = await store.createRun(owner, commodity)
        requestStarted = true
        const fetched = await (options.fetcher ?? fetchCommodity)(commodity, { deadlineAt })
        result.fetched = fetched.records.length; result.pages = fetched.pages; result.truncated = fetched.truncated
        result.request_status = fetched.error || fetched.truncated ? 'partial' : 'succeeded'
        result.request_error_category = fetched.errorCategory ?? null
        result.expected = fetched.total ?? null; result.missing = fetched.missingRecords ?? null
        assertOwned()
        const dedup = deduplicateRecords(fetched.records, commodity)
        result.rejected = dedup.rejected; result.conflicts = dedup.conflicts; result.duplicates = dedup.duplicates
        result.excluded_other_commodity = dedup.excluded
        if (options.diagnostics) result.diagnostics = {
          raw_commodity_name_frequency: rawCommodityNameFrequency(fetched.records),
          rejection_reason_counts: dedup.reasonCounts,
          rejected_record_samples: dedup.rejectedSamples,
          exclusion_reason_counts: dedup.exclusionCounts,
          excluded_record_samples: dedup.excludedSamples,
        }
        result.accepted = dedup.rows.length
        if (store && dedup.rows.length) {
          for (let start = 0; start < dedup.rows.length; start += 500) {
            assertOwned()
            const batch = dedup.rows.slice(start, start + 500).map((row) => ({ ...row, source_identity: sourceIdentity(row) }))
            const counts = await store.ingest(owner, batch)
            result.inserted = Number(result.inserted) + counts.inserted
            result.updated = Number(result.updated) + counts.updated
            result.unchanged = Number(result.unchanged) + counts.unchanged
          }
        }
        const issues: string[] = []
        if (fetched.error) issues.push(fetched.error)
        if (fetched.truncated) issues.push(fetched.missingRecords === null
          ? 'Pagination limit reached before completion could be verified.'
          : `Pagination limit reached with ${fetched.missingRecords} reported records remaining.`)
        if (dedup.rejected) issues.push(`${dedup.rejected} invalid or conflicting source records were rejected.`)
        result.error = issues.length ? issues.join(' ').slice(0, 240) : null
        result.status = result.error ? 'partial' : 'succeeded'
      } catch (error) {
        if (requestStarted && result.request_status === 'not_started') result.request_status = 'failed'
        if (error instanceof AgmarknetRequestError) result.request_error_category = error.category
        result.error = safeError(error)
        result.status = Number(result.pages) > 0 || Number(result.fetched) > 0 || Number(result.inserted) > 0 || Number(result.updated) > 0 ? 'partial' : 'failed'
      }
      if (store && runId) {
        try {
          assertOwned()
          await store.finalize(owner, runId, result.status as 'succeeded' | 'partial' | 'failed', result, result.error as string | null)
        } catch (error) {
          result.status = 'failed'
          result.error = safeError(error)
        }
      }
      results.push(result)
    }
  }

  try {
    if (store) await withMarketPriceLease(store, owner, execute)
    else await execute(() => undefined)
  } catch (error) {
    const message = safeError(error)
    results.push({ commodity: null, status: 'failed', error: message })
  }
  return { dry_run: dryRun, source: SOURCE, owner, results, successful: results.length > 0 && results.every((row) => row.status === 'succeeded') }
}
