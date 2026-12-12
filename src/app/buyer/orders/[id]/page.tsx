'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useParams } from 'next/navigation'
import dynamic from 'next/dynamic'
import { motion, AnimatePresence } from 'motion/react'
import { Reveal } from '@/components/motion'
import { Card, CardContent, Button, LoadingSpinner, Alert } from '@/components/ui'
import { 
  ArrowLeft, 
  Printer, 
  Truck, 
  Clock, 
  ShieldCheck, 
  FileJson, 
  Copy, 
  CheckCheck, 
  X, 
  Download,
  AlertCircle
} from 'lucide-react'
import { getCommodityImage, getCommodityAlt } from '@/lib/commodities'
import { useLanguage } from '@/contexts/LanguageContext'
import { Order, OrderStatus, formatOrderStatus } from '@/types/orders'
import { normalizeOrders } from '@/lib/orders/normalize'
import { cn } from '@/lib/utils'
import type { OrderRouteEstimate } from '@/lib/logistics/route'
import { fetchSavedHistoricalRoute } from '@/lib/logistics/historical-route'
import { TraceabilityPanel } from '@/components/traceability/traceability-panel'

const RouteMap = dynamic(
  () => import('@/components/logistics/route-map').then((module) => module.RouteMap),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-lg bg-surface-elevated" /> },
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOrderRouteEstimate(value: unknown): value is OrderRouteEstimate {
  return isRecord(value)
    && typeof value.order_id === 'string'
    && typeof value.order_reference === 'string'
    && typeof value.total_distance_km === 'number'
    && Array.isArray(value.stops)
}

export default function OrderDetailPage() {
  const { t } = useLanguage()
  const params = useParams<{ id: string }>()
  const orderId = params.id

  const [order, setOrder] = useState<Order | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showManifestModal, setShowManifestModal] = useState(false)
  const [copiedManifest, setCopiedManifest] = useState(false)
  const [confirmingReceipt, setConfirmingReceipt] = useState(false)
  const [savedRoute, setSavedRoute] = useState<OrderRouteEstimate | null>(null)
  const [plannedRoute, setPlannedRoute] = useState<OrderRouteEstimate | null>(null)
  const [routeLoadError, setRouteLoadError] = useState('')
  const [now, setNow] = useState(() => Date.now())

  const fetchOrder = useCallback(async () => {
    setLoading(true)
    try {
      const response = await fetch('/api/orders', { cache: 'no-store' })
      if (!response.ok) {
        throw new Error('Order history request failed')
      }
      const payload: unknown = await response.json()
      const orders = normalizeOrders(payload)
      const found = orders.find(orderRecord => orderRecord.id.toLowerCase() === orderId.toLowerCase())
      setOrder(found ?? null)
      setError(found ? '' : t('order_detail.order_not_found'))
      setRouteLoadError('')
      if (found && (found.status === 'shipped' || found.status === 'delivered')) {
        const { route, error: routeError } = await fetchSavedHistoricalRoute(found.id)
        if (routeError) {
          console.error('Historical route fetch failed:', routeError)
          setRouteLoadError(routeError instanceof Error ? routeError.message : 'Unable to retrieve the saved dispatch route.')
        }
        setSavedRoute(route)
        setPlannedRoute(null)
      } else if (found?.status === 'ready_for_pickup') {
        setSavedRoute(null)
        try {
          const response = await fetch('/api/ai/route-optimization', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ order_id: found.id }),
            cache: 'no-store',
          })
          const payload: unknown = await response.json()
          if (!response.ok || !isOrderRouteEstimate(payload)) {
            const message = isRecord(payload) && typeof payload.error === 'string'
              ? payload.error
              : 'Unable to retrieve the current route plan.'
            throw new Error(message)
          }
          setPlannedRoute(payload)
        } catch (routeError: unknown) {
          setPlannedRoute(null)
          setRouteLoadError(routeError instanceof Error ? routeError.message : 'Unable to retrieve the current route plan.')
        }
      } else {
        setSavedRoute(null)
        setPlannedRoute(null)
      }
    } catch (fetchError: unknown) {
      console.error('Order fetch error:', {
        message: fetchError instanceof Error ? fetchError.message : 'Unknown order history error',
      })
      setOrder(null)
      setError('Unable to load order details. Please try again.')
    } finally {
      setLoading(false)
    }
  }, [orderId, t])

  useEffect(() => {
    void Promise.resolve().then(fetchOrder)
  }, [fetchOrder])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  // Farmgate supplier allocations total
  const farmgateTotal = useMemo(() => {
    if (!order?.items) return 0
    return order.items.reduce((acc, item) => acc + item.subtotal, 0)
  }, [order])

  const quantitySummary = useMemo(() => {
    if (!order?.items) return ''
    const volumeByUnit = order.items.reduce<Record<string, number>>((totals, item) => {
      totals[item.unit] = (totals[item.unit] || 0) + item.quantity
      return totals
    }, {})
    return Object.entries(volumeByUnit)
      .map(([unit, quantity]) => `${quantity.toLocaleString()} ${unit}`)
      .join(' · ')
  }, [order])

  const averageRateSummary = useMemo(() => {
    if (!order?.items) return ''
    const totalsByUnit = order.items.reduce<Record<string, { quantity: number; amount: number }>>((totals, item) => {
      const current = totals[item.unit] || { quantity: 0, amount: 0 }
      current.quantity += item.quantity
      current.amount += item.subtotal
      totals[item.unit] = current
      return totals
    }, {})
    return Object.entries(totalsByUnit)
      .filter(([, totals]) => totals.quantity > 0)
      .map(([unit, totals]) => `₹${(totals.amount / totals.quantity).toFixed(2)} / ${unit}`)
      .join(' · ')
  }, [order])

  const primaryCommodity = order?.items?.[0]?.product_name || 'Product details unavailable'
  const dispatchAtCandidate = savedRoute?.dispatch_confirmed_at
    ? new Date(savedRoute.dispatch_confirmed_at)
    : null
  const dispatchAt = dispatchAtCandidate && Number.isFinite(dispatchAtCandidate.getTime())
    ? dispatchAtCandidate
    : null
  const estimatedArrivalCandidate = dispatchAt && Number.isFinite(savedRoute?.estimated_duration_minutes)
    ? new Date(dispatchAt.getTime() + (savedRoute?.estimated_duration_minutes ?? 0) * 60_000)
    : null
  const estimatedArrival = estimatedArrivalCandidate
    && Number.isFinite(estimatedArrivalCandidate.getTime())
    ? estimatedArrivalCandidate
    : null
  const remainingMilliseconds = estimatedArrival ? estimatedArrival.getTime() - now : null
  const remainingMinutes = remainingMilliseconds !== null && remainingMilliseconds > 0
    ? Math.ceil(remainingMilliseconds / 60_000)
    : 0
  const verificationRecords = (savedRoute?.verification_snapshot ?? []).filter(isRecord)
  const approvedVerificationCount = verificationRecords.filter((record) => record.decision === 'approved').length
  const latestVerificationDate = verificationRecords
    .map((record) => typeof record.verified_at === 'string' ? new Date(record.verified_at) : null)
    .filter((date): date is Date => date !== null && Number.isFinite(date.getTime()))
    .sort((left, right) => right.getTime() - left.getTime())[0]

  // Copy raw manifest JSON
  const handleCopyManifest = () => {
    if (!order) return
    navigator.clipboard.writeText(JSON.stringify(order, null, 2))
    setCopiedManifest(true)
    setTimeout(() => setCopiedManifest(false), 2000)
  }

  // Download raw manifest JSON file
  const handleDownloadManifest = () => {
    if (!order) return
    const blob = new Blob([JSON.stringify(order, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `manifest-${order.order_reference || 'order'}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const confirmReceipt = async () => {
    if (!order || order.status !== 'shipped') return
    setConfirmingReceipt(true)
    setError('')
    try {
      const response = await fetch('/api/orders/update-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: order.id, status: 'delivered' }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Unable to confirm order receipt.')
      await fetchOrder()
    } catch (receiptError) {
      setError(receiptError instanceof Error ? receiptError.message : 'Unable to confirm order receipt.')
    } finally {
      setConfirmingReceipt(false)
    }
  }

  // Status Badge Helper
  const renderStatusBadge = (status: OrderStatus) => {
    const label = t(`order.status.${status}`) || status.replace(/_/g, ' ')
    let colorClasses = 'bg-neutral-100 text-neutral-800 border-neutral-300 dark:bg-card-hover dark:text-neutral-200 dark:border-neutral-600'
    if (status === 'delivered') {
      colorClasses = 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
    } else if (status === 'pending') {
      colorClasses = 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
    } else if (status === 'confirmed') {
      colorClasses = 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
    } else if (status === 'processing') {
      colorClasses = 'bg-purple-50 text-purple-800 border-purple-300 dark:bg-purple-950/50 dark:text-purple-300 dark:border-purple-800'
    } else if (status === 'ready_for_pickup') {
      colorClasses = 'bg-sky-50 text-sky-800 border-sky-300 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800'
    } else if (status === 'shipped') {
      colorClasses = 'bg-primary/10 text-primary border-primary/20 dark:text-[#8FBF2E] dark:border-primary-800'
    } else if (status === 'cancelled' || status === 'rejected') {
      colorClasses = 'bg-red-50 text-red-800 border-red-300 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800'
    }

    return (
      <span className={cn('inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border uppercase tracking-wider', colorClasses)}>
        {label}
      </span>
    )
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] py-16">
        <LoadingSpinner size="lg" />
        <p className="mt-4 text-xs font-mono text-muted-foreground">
          {t('orders.operations_title')} — Loading order record...
        </p>
      </div>
    )
  }

  if (error || !order) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-12 space-y-6">
        <Link href="/buyer/orders" className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground">
          <ArrowLeft className="w-4 h-4" />
          {t('order_detail.back')}
        </Link>
        <Card className="border border-border bg-card-bg p-8 text-center space-y-4">
          <AlertCircle className="w-12 h-12 text-amber-500 mx-auto" />
          <h2 className="text-xl font-bold font-display text-foreground">{t('order_detail.order_not_found')}</h2>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Order ID <span className="font-mono font-bold text-foreground">{orderId}</span> is not present in the current procurement registry.
          </p>
          <div className="pt-2">
            <Link href="/buyer/orders">
              <Button variant="primary" size="sm">
                {t('order_detail.btn_all_orders')}
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    )
  }

  const formattedCreatedDate = new Date(order.created_at).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  })

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* 1. Top Navigation & Action Controls */}
      <Reveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
          <Link 
            href="/buyer/orders" 
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {t('order_detail.back')}
          </Link>

          <div className="flex items-center gap-2.5">
            <Link href={`/buyer/route?order_id=${order.id}`}>
              <Button variant="outline" size="sm" className="text-xs font-semibold border-border">
                <Truck className="w-3.5 h-3.5 mr-1.5 text-primary" />
                {t('common.view_route')}
              </Button>
            </Link>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowManifestModal(true)}
              className="text-xs font-semibold border-border"
            >
              <FileJson className="w-3.5 h-3.5 mr-1.5" />
              {t('order_detail.view_manifest_btn')}
            </Button>

            <Button 
              variant="outline" 
              size="sm" 
              onClick={() => window.print()}
              className="text-xs font-semibold border-border"
            >
              <Printer className="w-3.5 h-3.5 mr-1.5" />
              Print Order
            </Button>
          </div>
        </div>
      </Reveal>

      {/* 2. Order Header Identity */}
      <Reveal delay={0.05}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2">
          <div>
            <div className="flex items-center gap-2 mb-1 text-xs text-muted-foreground font-mono">
              <span className="font-bold text-foreground">Order reference: {order.order_reference || 'Reference unavailable'}</span>
              <span>•</span>
              <span>{t('order_detail.placed_on')} {formattedCreatedDate}</span>
              {order.buyer_name && (
                <>
                  <span>•</span>
                  <span>{order.buyer_name}</span>
                </>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold font-display tracking-tight text-foreground">
              {t('order_detail.consignment_title')}
            </h1>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              {t('order_detail.consignment_desc')}
            </p>
          </div>

          <div className="shrink-0">
            {renderStatusBadge(order.status)}
          </div>
        </div>
      </Reveal>

      {order.status === 'shipped' || order.status === 'delivered' ? (
        <Reveal delay={0.12}>
          <Card className="border border-border bg-card-bg shadow-sm">
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-foreground">Delivery tracking</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Destination: {order.delivery_address || 'Address unavailable'}
                  </p>
                </div>
                {order.status === 'shipped' && (
                  <span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
                    In transit
                  </span>
                )}
              </div>
              {routeLoadError ? (
                <Alert type="warning">
                  The saved dispatch route could not be loaded: {routeLoadError} Refresh the order to retry. No route has been recalculated.
                </Alert>
              ) : savedRoute && dispatchAt && estimatedArrival ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-md border border-border p-3">
                    <p className="text-xs text-muted-foreground">Dispatched</p>
                    <p className="mt-1 text-sm font-semibold text-foreground">{dispatchAt.toLocaleString()}</p>
                  </div>
                  <div className="rounded-md border border-border p-3">
                    <p className="text-xs text-muted-foreground">Saved estimated arrival</p>
                    <p className="mt-1 text-sm font-semibold text-foreground">{estimatedArrival.toLocaleString()}</p>
                  </div>
                  <div className="rounded-md border border-border p-3">
                    <p className="text-xs text-muted-foreground">Saved route estimate</p>
                    <p className="mt-1 text-sm font-semibold text-foreground">
                      {savedRoute.total_distance_km.toFixed(1)} km · {Math.round(savedRoute.estimated_duration_minutes)} min
                    </p>
                  </div>
                  {order.status === 'shipped' && remainingMinutes > 0 && (
                    <p className="text-sm font-semibold text-teal-700 dark:text-teal-300 sm:col-span-3" aria-live="polite">
                      About {Math.floor(remainingMinutes / 60)} hr {remainingMinutes % 60} min remain in the saved estimate.
                    </p>
                  )}
                  {order.status === 'shipped' && now > estimatedArrival.getTime() && (
                    <Alert type="warning" className="sm:col-span-3">
                      Expected arrival time has passed. The order remains in transit until you confirm receipt.
                    </Alert>
                  )}
                  {order.status === 'shipped' && now <= estimatedArrival.getTime() && (
                    <p className="text-xs text-muted-foreground sm:col-span-3">
                      This ETA is calculated from the saved dispatch time and route estimate. It is not live GPS tracking.
                    </p>
                  )}
                </div>
              ) : (
                <Alert type="info">
                  The saved historical dispatch snapshot or dispatch-time estimate is unavailable. No route or arrival time has been reconstructed.
                </Alert>
              )}
              {savedRoute && savedRoute.stops.length > 0 && (
                <RouteMap
                  stops={savedRoute.stops}
                  routeGeometry={savedRoute.route_geometry}
                  verificationSnapshot={savedRoute.verification_snapshot}
                  historical
                  verificationPoint={savedRoute.verification_point
                    ? {
                      id: savedRoute.verification_point.id,
                      name: savedRoute.verification_point.name,
                      address: savedRoute.verification_point.address,
                      location: savedRoute.verification_point.location,
                      afterSequence: savedRoute.verification_point.insertion_after_sequence,
                    }
                    : null}
                />
              )}
            </CardContent>
          </Card>
        </Reveal>
      ) : null}

      {order.status === 'ready_for_pickup' ? (
        <Reveal delay={0.12}>
          <Card className="border border-border bg-card-bg shadow-sm">
            <CardContent className="space-y-4 p-5">
              <div>
                <h2 className="text-base font-bold text-foreground">{t('route_map.planned_title')}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t('route_map.planned_description')}
                </p>
              </div>
              {routeLoadError ? (
                <Alert type="warning">{t('route_map.planned_unavailable')} {routeLoadError}</Alert>
              ) : plannedRoute ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    {plannedRoute.total_distance_km.toFixed(1)} km · {plannedRoute.verification_points?.length
                      ? plannedRoute.verification_points.map((point) => point.name).join(', ')
                      : plannedRoute.verification_point?.name || t('route_map.verification_pending')}
                  </p>
                  <RouteMap
                    stops={plannedRoute.stops}
                    routeGeometry={plannedRoute.route_geometry}
                    verificationSnapshot={plannedRoute.verification_snapshot}
                    verificationPoint={plannedRoute.verification_point
                      ? {
                        id: plannedRoute.verification_point.id,
                        name: plannedRoute.verification_point.name,
                        address: plannedRoute.verification_point.address,
                        location: plannedRoute.verification_point.location,
                        afterSequence: plannedRoute.verification_point.insertion_after_sequence,
                      }
                      : null}
                  />
                </>
              ) : (
                <Alert type="info">{t('route_map.planned_unavailable')}</Alert>
              )}
            </CardContent>
          </Card>
        </Reveal>
      ) : null}

      {/* 3. Lifecycle Timeline */}
      <Reveal delay={0.1}>
        <Card className="border border-border bg-card-bg shadow-sm">
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-border pb-2.5">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-primary" />
              <h3 className="font-display font-bold text-xs uppercase tracking-wider text-foreground">
                {t('order_detail.timeline_heading')}
              </h3>
            </div>
            <span className="text-[11px] text-muted-foreground italic">
              {t('order_detail.status_supported_note')}
            </span>
          </div>

          {/* Recorded lifecycle events only */}
          {order.status === 'cancelled' || order.status === 'rejected' ? (
            <Alert type="error">
              This procurement order was marked as {order.status.toUpperCase()} and removed from active fulfillment.
            </Alert>
          ) : !order.lifecycle_history?.length ? (
            <p className="text-sm text-muted-foreground">
              No status transition history is recorded for this order yet.
            </p>
          ) : (
            <ol className="space-y-3">
              {order.lifecycle_history.map((event) => (
                <li key={event.id} className="flex items-start gap-3 border-l-2 border-primary/40 pl-4 py-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-foreground">
                      {event.from_status
                        ? `${formatOrderStatus(event.from_status)} → ${formatOrderStatus(event.to_status)}`
                        : `Order opened as ${formatOrderStatus(event.to_status)}`}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {event.actor_role ? `Recorded by ${event.actor_role}` : 'Actor unavailable for this legacy event'}
                      {event.notes ? ` · ${event.notes}` : ''}
                    </p>
                  </div>
                  <time className="shrink-0 text-right text-xs font-mono text-muted-foreground">
                    {new Date(event.changed_at).toLocaleString()}
                  </time>
                </li>
              ))}
            </ol>
          )}
          {savedRoute?.historical && verificationRecords.length > 0 && (
            <div className="rounded-lg border border-amber-300/50 bg-amber-50/40 p-3 dark:border-amber-900/50 dark:bg-amber-950/20">
              <p className="text-sm font-semibold text-foreground">Dispatch-time verification snapshot</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {approvedVerificationCount} of {verificationRecords.length} latest allocation records were approved.
                {latestVerificationDate ? ` Most recent record: ${latestVerificationDate.toLocaleString()}.` : ''}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                This application record does not independently certify a real-world physical inspection.
              </p>
            </div>
          )}
          {order.status === 'shipped' && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-border pt-4">
              <p className="text-sm text-muted-foreground">
                Confirm receipt only after the produce has arrived.
              </p>
              <Button
                variant="success"
                size="sm"
                onClick={confirmReceipt}
                isLoading={confirmingReceipt}
                disabled={confirmingReceipt}
              >
                Confirm receipt
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      </Reveal>

      <Reveal delay={0.13}>
        <Card className="border border-border bg-card-bg shadow-sm">
          <CardContent className="p-5">
            <TraceabilityPanel
              orderId={order.id}
              title="Order blockchain traceability"
            />
          </CardContent>
        </Card>
      </Reveal>

      {/* 4. Batch PO Summary Banner */}
      <Reveal delay={0.15}>
        <Card className="border border-border bg-card-bg shadow-sm overflow-hidden">
          <div className="p-5 sm:p-6 bg-primary/5 dark:bg-primary-950/30 border-b border-border flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <div className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border border-border shrink-0 bg-neutral-100 dark:bg-card-hover">
                <Image
                  src={getCommodityImage(primaryCommodity)}
                  alt={getCommodityAlt(primaryCommodity)}
                  fill
                  sizes="80px"
                  className="object-cover"
                />
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-primary dark:text-[#8FBF2E]">
                  {t('order_detail.batch_po')}
                </span>
                <h2 className="text-xl sm:text-2xl font-bold font-display text-foreground mt-0.5">
                  {quantitySummary || 'No quantity recorded'} {primaryCommodity}
                </h2>
                <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 font-mono">
                  {order.items?.length || 0} consolidated lot(s) aggregated direct from farmgate
                </p>
              </div>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-4 md:border-l md:border-border md:pl-6">
              <div>
                <span className="text-xs text-muted-foreground uppercase tracking-wider block">{t('order_detail.total_net_val')}</span>
                <span className="text-2xl font-bold font-mono text-foreground">
                  ₹{order.total_amount.toLocaleString()}
                </span>
              </div>

              {order.intermediary_savings !== null && order.intermediary_savings > 0 ? (
                <div className="p-3 rounded-lg bg-emerald-50/80 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{t('orders.col_savings')}</span>
                  </div>
                  <span className="text-base font-bold font-mono text-emerald-700 dark:text-emerald-400 block mt-0.5">
                    ₹{order.intermediary_savings.toLocaleString()}
                  </span>
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block">
                    Stored on this order
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          {/* 5. Supplier Lot Allocations Table */}
          <CardContent className="p-6 space-y-6">
            <div>
              <h3 className="font-display font-bold text-sm text-foreground uppercase tracking-wider mb-3">
                {t('order_detail.matched_producers')} ({order.items?.length || 0})
              </h3>

              <div className="overflow-x-auto border border-border rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-neutral-50 dark:bg-card-bg border-b border-border text-muted-foreground uppercase tracking-wider font-semibold text-[11px]">
                      <th className="py-3 px-4">{t('order_detail.col_supplier')}</th>
                      <th className="py-3 px-4 font-mono">{t('order_detail.volume')}</th>
                      <th className="py-3 px-4 font-mono">Price / Unit</th>
                      <th className="py-3 px-4 font-mono text-right">{t('order_detail.col_payout')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {(order.items || []).map((item, idx) => (
                      <tr key={item.id || idx} className="hover:bg-neutral-50/50 dark:hover:bg-card-hover">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-foreground text-sm">{item.farmer_name}</div>
                          <span className="text-[11px] text-muted-foreground font-mono">
                            {item.product_name} {item.product_variety ? `(${item.product_variety})` : ''} • Lot ID: {item.id}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                          {item.quantity} {item.unit}
                        </td>

                        <td className="py-3.5 px-4 font-mono text-muted-foreground">
                          ₹{item.price_per_unit} / {item.unit}
                        </td>

                        <td className="py-3.5 px-4 font-mono font-bold text-foreground text-right text-sm">
                          ₹{item.subtotal.toLocaleString()}
                        </td>
                      </tr>
                    ))}

                    {/* Subtotal Row */}
                    <tr className="bg-neutral-50 dark:bg-card-bg/50 font-bold border-t-2 border-border">
                      <td className="py-3.5 px-4 text-foreground">
                        {t('order_detail.farmgate_total')}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-foreground">
                        {quantitySummary || '—'}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-muted-foreground text-xs">
                        {averageRateSummary || '—'}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-foreground text-right text-sm">
                        ₹{farmgateTotal.toLocaleString()}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {/* 6. Financial Settlement Card & Delivery Specs */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Financial Settlement Breakdown */}
              <div className="p-4 rounded-xl border border-border bg-neutral-50/50 dark:bg-card-bg/40 space-y-3">
                <span className="text-[11px] uppercase tracking-wider font-bold text-muted-foreground block">
                  Financial Settlement Breakdown
                </span>

                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('order_detail.farmgate_total')}:</span>
                    <span className="font-mono font-bold text-foreground">₹{farmgateTotal.toLocaleString()}</span>
                  </div>

                  {/* Logistics cost row */}
                  {order.logistics_cost && order.logistics_cost > 0 ? (
                    <div className="flex items-center justify-between border-t border-border pt-1">
                      <span className="text-muted-foreground">{t('order_detail.logistics_cost_label')}:</span>
                      <span className="font-mono font-semibold text-foreground">₹{order.logistics_cost.toLocaleString()}</span>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between border-t-2 border-border pt-2 text-sm font-bold">
                    <span className="text-foreground">{t('order_detail.net_settlement')}:</span>
                    <span className="font-mono text-primary dark:text-[#8FBF2E]">
                      ₹{(order.total_amount || farmgateTotal).toLocaleString()}
                    </span>
                  </div>

                  {order.intermediary_savings ? (
                    <div className="flex items-center justify-between pt-1 text-emerald-700 dark:text-emerald-400 text-xs font-semibold">
                      <span>{t('order_detail.market_savings')}:</span>
                      <span className="font-mono font-bold">₹{order.intermediary_savings.toLocaleString()}</span>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Delivery Destination & Route Integration */}
              <div className="p-4 rounded-xl border border-border bg-neutral-50/50 dark:bg-card-bg/40 space-y-3 flex flex-col justify-between">
                <div>
                  <span className="text-[11px] uppercase tracking-wider font-bold text-muted-foreground block">
                    {t('order_detail.delivery_address')}
                  </span>
                  <p className="text-sm font-semibold text-foreground mt-1">
                    {order.delivery_address || 'Delivery address not provided'}
                  </p>
                  {order.delivery_lat != null && order.delivery_lng != null && (
                    <p className="text-xs font-mono text-muted-foreground mt-0.5">
                      Delivery coordinates: {order.delivery_lat.toFixed(5)}, {order.delivery_lng.toFixed(5)}
                    </p>
                  )}
                  {order.notes && (
                    <p className="text-xs text-muted-foreground italic mt-1.5">
                      Note: {order.notes}
                    </p>
                  )}
                </div>

                <div className="pt-2 border-t border-border flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Logistics Planning:</span>
                  <Link href={`/buyer/route?order_id=${order.id}`}>
                    <Button variant="primary" size="sm" className="text-xs">
                      <Truck className="w-3.5 h-3.5 mr-1" />
                      {t('common.view_route')}
                    </Button>
                  </Link>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </Reveal>

      {/* 7. Raw Manifest Modal */}
      <AnimatePresence>
        {showManifestModal && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ opacity: 0, scale: 0.98, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, y: 8 }}
              transition={{ duration: 0.2 }}
              className="bg-card-bg border border-border rounded-xl shadow-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between p-4 border-b border-border">
                <div className="flex items-center gap-2">
                  <FileJson className="w-5 h-5 text-primary" />
                  <h3 className="font-display font-bold text-base text-foreground">
                    Order Manifest: {order.order_reference || 'Reference unavailable'}
                  </h3>
                </div>
                <button
                  onClick={() => setShowManifestModal(false)}
                  className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-card-hover text-muted-foreground"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-4 overflow-y-auto flex-1 bg-neutral-950 text-neutral-100 text-xs font-mono rounded-b-xl">
                <pre className="whitespace-pre-wrap">{JSON.stringify(order, null, 2)}</pre>
              </div>

              <div className="p-3 border-t border-border flex items-center justify-between bg-card-bg">
                <span className="text-xs text-muted-foreground font-mono">
                  {order.items?.length || 0} items • Status: {order.status}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleDownloadManifest}
                    className="text-xs"
                  >
                    <Download className="w-3.5 h-3.5 mr-1" />
                    Save JSON
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleCopyManifest}
                    className="text-xs"
                  >
                    {copiedManifest ? (
                      <>
                        <CheckCheck className="w-3.5 h-3.5 mr-1 text-emerald-500" />
                        {t('matching.copied')}
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 mr-1" />
                        {t('matching.btn_copy_json')}
                      </>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => setShowManifestModal(false)}
                    className="text-xs"
                  >
                    {t('matching.btn_close')}
                  </Button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
