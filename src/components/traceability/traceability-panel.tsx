'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react'
import { Alert, LoadingSpinner } from '@/components/ui'
import {
  getSepoliaExplorerUrl,
  isSafeProcessingError,
  sortBusinessChronology,
  traceabilityEventLabel,
  traceabilityStatusLabel,
  TRACEABILITY_EVENT_TYPES,
  type TraceabilityCursor,
  type TraceabilityEvent,
  type TraceabilityResponse,
} from '@/lib/traceability'

type TraceabilityPanelProps = {
  orderId?: string
  productId?: string
  title?: string
  compact?: boolean
  allowFilters?: boolean
}

export function TraceabilityPanel({
  orderId,
  productId,
  title = 'Blockchain traceability',
  compact = false,
  allowFilters = false,
}: TraceabilityPanelProps) {
  const [events, setEvents] = useState<TraceabilityEvent[]>([])
  const [cursor, setCursor] = useState<TraceabilityCursor>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [eventFilter, setEventFilter] = useState('all')

  const load = useCallback(async (nextCursor: TraceabilityCursor = null) => {
    if (!orderId && !productId) return
    if (nextCursor) setLoadingMore(true)
    else setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({
        limit: compact ? '25' : '50',
      })
      if (orderId) params.set('order_id', orderId)
      if (productId) params.set('product_id', productId)
      if (nextCursor) {
        params.set('before_created_at', nextCursor.created_at)
        params.set('before_id', nextCursor.id)
      }
      const response = await fetch(`/api/traceability?${params.toString()}`, {
        cache: 'no-store',
      })
      const payload = await response.json().catch(() => null) as TraceabilityResponse & { error?: string } | null
      if (!response.ok) {
        throw new Error(payload?.error || 'Unable to load traceability records.')
      }
      const loaded = Array.isArray(payload?.events) ? payload.events : []
      setEvents(current => nextCursor ? [...current, ...loaded] : loaded)
      setCursor(payload?.next_cursor ?? null)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load traceability records.')
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }, [compact, orderId, productId])

  useEffect(() => {
    void Promise.resolve().then(() => load())
  }, [load])

  const filteredEvents = useMemo(() => sortBusinessChronology(events).filter(event => {
    if (statusFilter !== 'all' && event.status !== statusFilter) return false
    if (eventFilter !== 'all' && event.event_type !== eventFilter) return false
    return true
  }), [events, eventFilter, statusFilter])

  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
            <ShieldCheck className="h-4 w-4 text-primary" />
            {title}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Ethereum Sepolia testnet · Tamper-evident evidence, not physical-quality certification.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {allowFilters && (
        <div className="flex flex-wrap gap-2">
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
            aria-label="Filter blockchain status"
          >
            <option value="all">All blockchain statuses</option>
            {['pending', 'processing', 'submitted', 'confirmed', 'failed', 'integrity_conflict'].map(status => (
              <option key={status} value={status}>{traceabilityStatusLabel(status)}</option>
            ))}
          </select>
          <select
            value={eventFilter}
            onChange={(event) => setEventFilter(event.target.value)}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
            aria-label="Filter event type"
          >
            <option value="all">All event types</option>
            {TRACEABILITY_EVENT_TYPES.map(type => (
              <option key={type} value={type}>{traceabilityEventLabel(type)}</option>
            ))}
          </select>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
          <LoadingSpinner size="sm" />
          Loading traceability records...
        </div>
      ) : error ? (
        <Alert type="error">{error}</Alert>
      ) : filteredEvents.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center">
          <AlertCircle className="mx-auto h-5 w-5 text-muted-foreground" />
          <p className="mt-2 text-xs text-muted-foreground">
            {events.length === 0
              ? 'No blockchain traceability record is available for this item.'
              : 'No records match the selected filters.'}
          </p>
        </div>
      ) : (
        <ol className="space-y-2">
          {filteredEvents.map(event => {
            const explorerUrl = getSepoliaExplorerUrl(event.transaction_hash, event.chain_id)
            const statusLabel = traceabilityStatusLabel(event.status)
            const statusClasses = event.status === 'confirmed'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
              : event.status === 'failed' || event.status === 'integrity_conflict'
                ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300'
                : event.status === 'submitted'
                  ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-300'
                  : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300'

            return (
              <li key={event.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground">
                      {traceabilityEventLabel(event.event_type)}
                    </p>
                    <time className="mt-0.5 block text-[11px] text-muted-foreground">
                      Business record: {new Date(event.created_at).toLocaleString()}
                    </time>
                  </div>
                  <span className={`inline-flex rounded-full border px-2 py-1 text-[10px] font-semibold ${statusClasses}`}>
                    {statusLabel}
                  </span>
                </div>
                <div className="mt-2 grid gap-1 text-[11px] text-muted-foreground sm:grid-cols-2">
                  {explorerUrl && (
                    <a
                      href={explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={event.transaction_hash ?? undefined}
                      className="inline-flex items-center gap-1 break-all text-primary hover:underline"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      View on Etherscan · {event.transaction_hash?.slice(0, 10)}…
                    </a>
                  )}
                  {event.confirmation_block_number !== null && (
                    <span>Confirmation block: {String(event.confirmation_block_number)}</span>
                  )}
                  {event.confirmed_at && (
                    <span>Confirmed: {new Date(event.confirmed_at).toLocaleString()}</span>
                  )}
                  {event.evidence_hash && (
                    <span className="break-all">Evidence digest: {event.evidence_hash}</span>
                  )}
                  {event.evidence_schema_version !== null && (
                    <span>Schema version: {event.evidence_schema_version}</span>
                  )}
                  {isSafeProcessingError(event.last_error_code) && (
                    <span>Processing code: {event.last_error_code}</span>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}

      {cursor && (
        <button
          type="button"
          onClick={() => void load(cursor)}
          disabled={loadingMore}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          {loadingMore ? 'Loading...' : 'Load more'}
        </button>
      )}
    </section>
  )
}
