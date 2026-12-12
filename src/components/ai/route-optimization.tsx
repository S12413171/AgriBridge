'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, LoadingSpinner } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'
import { useLanguage } from '@/contexts/LanguageContext'
import { Order } from '@/types/orders'
import { normalizeOrders } from '@/lib/orders/normalize'
import { OrderRouteEstimate, RouteStop } from '@/lib/logistics/route'
import { ConsignmentVerification } from '@/components/logistics/consignment-verification'
import { ArrowLeft, CheckCircle2, Clipboard, MapPin, Printer, RotateCw, Truck } from 'lucide-react'

const RouteMap = dynamic(
  () => import('@/components/logistics/route-map').then((module) => module.RouteMap),
  { ssr: false, loading: () => <div className="h-[360px] animate-pulse rounded-lg bg-surface-elevated sm:h-[440px]" /> },
)

export interface RouteOptimizationProps {
  initialOrderId?: string
  backHref?: string
  showFullUI?: boolean
  onOrderPlacement?: (routeData: RouteOptimizationResult) => void
}

export type RouteOptimizationResult = OrderRouteEstimate
export type { RouteStop }

function isRouteResult(value: unknown): value is RouteOptimizationResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const result = value as Record<string, unknown>
  return typeof result.order_id === 'string'
    && typeof result.order_reference === 'string'
    && typeof result.total_distance_km === 'number'
    && Array.isArray(result.stops)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatQuantities(quantities: Record<string, number>): string {
  return Object.entries(quantities)
    .map(([unit, quantity]) => `${quantity.toLocaleString()} ${unit}`)
    .join(' · ')
}

function locationText(stop: RouteStop): string {
  return stop.address?.trim() || 'Address not provided'
}

function historicalUnavailable(value: unknown): boolean {
  return typeof value === 'object' && value !== null
    && 'historical_unavailable' in value && value.historical_unavailable === true
}

export function RouteOptimization({
  initialOrderId,
  backHref = '/buyer/orders',
  onOrderPlacement,
}: RouteOptimizationProps) {
  const { t } = useLanguage()
  const { user } = useAuth()
  const orderId = initialOrderId
  const [order, setOrder] = useState<Order | null>(null)
  const [route, setRoute] = useState<RouteOptimizationResult | null>(null)
  const [capacityKg, setCapacityKg] = useState('')
  const [loading, setLoading] = useState(false)
  const [dispatching, setDispatching] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [historyUnavailable, setHistoryUnavailable] = useState(false)
  const [verifiedOrderId, setVerifiedOrderId] = useState('')
  const [verificationProgress, setVerificationProgress] = useState({ orderId: '', approved: 0, total: 0 })

  const loadOrder = useCallback(async () => {
    if (!orderId) {
      setError('Select an order to build its route.')
      return null
    }
    const response = await fetch('/api/orders', { cache: 'no-store' })
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      throw new Error(typeof payload?.error === 'string' ? payload.error : 'Unable to load order details.')
    }
    const orders = normalizeOrders(payload)
    const found = orders.find((record) => record.id.toLowerCase() === orderId.toLowerCase())
    if (!found) throw new Error('The order was not found or is not accessible.')
    setOrder(found)
    return found
  }, [orderId])

  const calculateRoute = useCallback(async (currentOrder: Order | null) => {
    if (!currentOrder) {
      setError('Load an accessible order before calculating its route.')
      return
    }
    if (['shipped', 'delivered'].includes(currentOrder.status)) {
      setError('Completed orders can only display their saved dispatch route.')
      return
    }
    const capacity = capacityKg.trim() === '' ? null : Number(capacityKg)
    if (capacity !== null && (!Number.isFinite(capacity) || capacity <= 0 || capacity > 100000)) {
      setError('Enter a planning vehicle capacity between 1 and 100000 kg.')
      return
    }
    setLoading(true)
    setError('')
    setNotice('')
    setHistoryUnavailable(false)
    try {
      const response = await fetch('/api/ai/route-optimization', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: currentOrder.id, vehicle_capacity_kg: capacity }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const message = typeof payload === 'object' && payload !== null
          && 'error' in payload && typeof payload.error === 'string'
          ? payload.error
          : 'Unable to calculate this route.'
        throw new Error(message)
      }
      if (!isRouteResult(payload)) throw new Error('The route service returned an invalid response.')
      setRoute(payload)
      onOrderPlacement?.(payload)
    } catch (routeError) {
      setRoute(null)
      setError(routeError instanceof Error ? routeError.message : 'Unable to calculate this route.')
    } finally {
      setLoading(false)
    }
  }, [capacityKg, onOrderPlacement])

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    setRoute(null)
    setHistoryUnavailable(false)
    try {
      const loadedOrder = await loadOrder()
      if (!loadedOrder) return
      if (loadedOrder.status === 'shipped' || loadedOrder.status === 'delivered') {
        setRoute(null)
        const response = await fetch(
          `/api/ai/route-optimization?order_id=${encodeURIComponent(loadedOrder.id)}`,
          { cache: 'no-store' },
        )
        const payload: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          const message = typeof payload === 'object' && payload !== null
            && 'error' in payload && typeof payload.error === 'string'
            ? payload.error
            : 'Unable to load saved dispatch history.'
          throw new Error(message)
        }
        if (historicalUnavailable(payload)) {
          setHistoryUnavailable(true)
          return
        }
        if (!isRouteResult(payload)) throw new Error('The saved dispatch route has an invalid format.')
        setHistoryUnavailable(false)
        setRoute(payload)
        return
      }
      setHistoryUnavailable(false)
      await calculateRoute(loadedOrder)
    } catch (loadError) {
      setRoute(null)
      setError(loadError instanceof Error ? loadError.message : 'Unable to load order details.')
    } finally {
      setLoading(false)
    }
  }, [calculateRoute, loadOrder])

  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  useEffect(() => {
    void refreshRef.current()
  }, [orderId])

  const handleVerificationCompleteChange = useCallback((
    complete: boolean,
    approvedAllocations: number,
    allocationCount: number,
  ) => {
    setVerifiedOrderId(complete ? orderId || '' : '')
    setVerificationProgress({ orderId: orderId || '', approved: approvedAllocations, total: allocationCount })
  }, [orderId])

  const handleAssignmentChange = useCallback(() => {
    if (order) void calculateRoute(order)
  }, [calculateRoute, order])

  const verificationComplete = Boolean(orderId) && verifiedOrderId === orderId
  const currentVerificationProgress = verificationProgress.orderId === orderId
    ? verificationProgress
    : { approved: 0, total: 0 }
  const adminDispatchWorkflow = user?.role === 'admin'
    && order?.status === 'ready_for_pickup'
    && !route?.historical
  const workflowSteps = [
    { title: 'Order and suppliers', done: Boolean(route) },
    { title: 'Pickup locations', done: Boolean(route?.stops.length) },
    { title: 'Geographic route', done: Boolean(route?.stops.length) },
    { title: 'Physical verification', done: verificationComplete },
    { title: 'Vehicle capacity', done: route?.capacity_status === 'within_capacity' },
    { title: 'Final dispatch', done: Boolean(order && ['shipped', 'delivered'].includes(order.status)) },
  ]

  const handleDispatch = async () => {
    if (!order || !route || route.capacity_status !== 'within_capacity') return
    setDispatching(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/orders/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: order.id,
          vehicle_capacity_kg: Number(capacityKg),
        }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || 'Unable to confirm dispatch.')
      setNotice(`Dispatch confirmed for ${order.order_reference || 'this order'}.`)
      await refresh()
    } catch (dispatchError) {
      setError(dispatchError instanceof Error ? dispatchError.message : 'Unable to confirm dispatch.')
    } finally {
      setDispatching(false)
    }
  }

  const manifestQuantities = useMemo(
    () => route ? formatQuantities(route.total_quantity_by_unit) : '',
    [route],
  )
  const verificationSnapshot = useMemo(
    () => route?.verification_snapshot?.filter(isRecord) ?? [],
    [route],
  )

  const printManifest = () => window.print()
  const copyRouteSummary = async () => {
    if (!route) return
    const summary = [
      `Order ${route.order_reference}`,
      `Route: ${route.mode === 'single_supplier_direct_delivery' ? 'single-supplier direct delivery' : 'multi-supplier consolidated pickup'}`,
      `Stops: ${route.stop_count} · Suppliers: ${route.supplier_count}`,
      `Allocated quantities: ${manifestQuantities}`,
      `Estimated ${route.routing_method === 'road' ? 'road' : 'straight-line'} distance: ${route.total_distance_km} km`,
      `Estimated duration: ${route.estimated_duration_minutes} minutes`,
      `Physical inspection allowance: ${route.inspection_time_minutes} minutes (${route.inspection_time_assumption})`,
      ...route.stops.map((stop) =>
        `${stop.sequence}. ${stop.type === 'pickup' ? 'Pickup' : stop.type === 'verification' ? 'Physical verification center' : 'Delivery'} — ${stop.type === 'pickup' ? stop.farmer_name : stop.type === 'verification' ? stop.verification_point_name : stop.buyer_name}; ${locationText(stop)}; ${formatQuantities(stop.quantity_by_unit)}`,
      ),
      route.distance_methodology,
      route.duration_assumption,
    ].join('\n')
    try {
      await navigator.clipboard.writeText(summary)
      setNotice('Route summary copied.')
    } catch {
      setError('Unable to copy the route summary. Check clipboard permissions and try again.')
    }
  }

  return (
    <div className="dispatch-layout space-y-5">
      <header className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <nav className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Link href={backHref} className="hover:text-foreground">{t('route.breadcrumb_orders')}</Link>
            <span>/</span>
            <span className="font-mono text-foreground">
              {order?.order_reference || 'Order reference unavailable'}
            </span>
          </nav>
          <h1 className="text-2xl font-bold font-display text-foreground">{t('route.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Actual order allocations and stored profile coordinates; no sample locations are substituted.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void refresh()} isLoading={loading}>
            <RotateCw className="mr-1.5 h-4 w-4" />
            {t('common.refresh')}
          </Button>
          {route && (
            <>
              <Button variant="outline" size="sm" onClick={() => void copyRouteSummary()}>
                <Clipboard className="mr-1.5 h-4 w-4" />
                Copy route summary
              </Button>
              <Button variant="outline" size="sm" onClick={printManifest}>
                <Printer className="mr-1.5 h-4 w-4" />
                Print dispatch manifest
              </Button>
            </>
          )}
        </div>
      </header>

      {error && <Alert type="error" onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert type="success" onClose={() => setNotice('')}>{notice}</Alert>}
      {order && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>Order status:</span>
          <Badge variant={['shipped', 'delivered'].includes(order.status) ? 'success' : 'default'}>
            {order.status.replaceAll('_', ' ')}
          </Badge>
        </div>
      )}
      {adminDispatchWorkflow && (
        <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Dispatch workflow progress">
          {workflowSteps.map((step, index) => {
            const capacityExceeded = index === 4 && route?.capacity_status === 'exceeded'
            const complete = step.done
            return (
              <li key={step.title} className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border bg-card-bg p-3">
                <span className="min-w-0 text-sm font-medium text-foreground">
                  <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface-elevated text-xs">
                    {index + 1}
                  </span>
                  {step.title}
                </span>
                <Badge variant={complete ? 'success' : capacityExceeded ? 'danger' : 'warning'}>
                  {complete ? 'Complete' : capacityExceeded ? 'Over capacity' : index === 5 ? 'Blocked' : 'Pending'}
                </Badge>
              </li>
            )
          })}
        </ol>
      )}

      {historyUnavailable && (
        <Alert type="warning">
          This order was shipped or delivered before a dispatch snapshot was saved. Historical route details are unavailable; no route has been reconstructed from current profile locations.
        </Alert>
      )}

      {loading && !route ? (
        <div className="flex min-h-48 items-center justify-center">
          <LoadingSpinner size="lg" />
        </div>
      ) : route ? (
        <>
          {route.historical && (
            <Alert type="info">
              Read-only historical dispatch snapshot saved on {route.dispatch_confirmed_at
                ? new Date(route.dispatch_confirmed_at).toLocaleString()
                : 'an unknown date'}. Current profile locations are not used.
            </Alert>
          )}
          {route.historical && verificationSnapshot.length > 0 && (
            <Card className="border border-border bg-card-bg">
              <CardHeader className="border-b border-border">
                <CardTitle className="text-base text-foreground">Immutable physical verification snapshot</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 p-4">
                {verificationSnapshot.map((record, index) => (
                  <div key={typeof record.id === 'string' ? record.id : `verification-${index}`} className="rounded-lg border border-border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-foreground">
                        {typeof record.declared_product_name === 'string' ? record.declared_product_name : 'Product allocation'}
                      </p>
                      <Badge variant={record.decision === 'approved' ? 'success' : 'danger'}>
                        {typeof record.decision === 'string' ? record.decision : 'Unknown'}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Declared {String(record.declared_quantity)} {String(record.quantity_unit)} · measured {String(record.measured_quantity)} {String(record.quantity_unit)}
                      · verifier {String(record.verifier_user_id)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {String(record.location_name)} · server recorded {typeof record.verified_at === 'string'
                        ? new Date(record.verified_at).toLocaleString()
                        : 'timestamp unavailable'}
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                      Evidence SHA-256: {String(record.evidence_sha256)}
                    </p>
                    {typeof record.id === 'string' && (
                      <a
                        className="mt-2 inline-block text-xs font-semibold text-primary underline"
                        href={`/api/logistics/verification-evidence?order_id=${encodeURIComponent(route.order_id)}&verification_id=${encodeURIComponent(record.id)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open private inspection evidence (5-minute link)
                      </a>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
          <Card className="border border-border bg-card-bg">
            <CardHeader className="border-b border-border">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-base text-foreground">
                    1. Order and supplier summary · <span className="font-mono">{route.order_reference}</span>
                  </CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {route.mode === 'single_supplier_direct_delivery'
                      ? 'Single-supplier direct delivery'
                      : 'Multi-supplier consolidated pickup'}
                  </p>
                </div>
                <Badge variant={route.capacity_status === 'within_capacity' ? 'success' : 'warning'}>
                  {route.capacity_status === 'within_capacity'
                    ? 'Capacity verified'
                    : route.capacity_status === 'exceeded'
                      ? 'Capacity exceeded'
                      : 'Capacity unverified'}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="text-xs text-muted-foreground">Suppliers</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">{route.supplier_count}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Actual stops</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">{route.stop_count}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Supplier load</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">
                  {route.total_load_kg === null ? 'Weight unknown' : `${route.total_load_kg.toLocaleString()} kg`}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Allocation quantities</p>
                <p className="mt-1 font-mono text-sm font-bold text-foreground">{manifestQuantities}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Verification progress</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">
                  {currentVerificationProgress.approved}/{currentVerificationProgress.total || order?.items.length || 0} approved
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Physical verification stops</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">
                  {route.stops.filter((stop) => stop.type === 'verification').length}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  Estimated {route.routing_method === 'road' ? 'road' : 'straight-line fallback'} distance
                </p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">{route.total_distance_km} km</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Estimated duration</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">{route.estimated_duration_minutes} min</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Physical inspection allowance</p>
                <p className="mt-1 font-mono text-xl font-bold text-foreground">
                  {typeof route.inspection_time_minutes === 'number'
                    ? `${route.inspection_time_minutes} min`
                    : 'Not recorded'}
                </p>
              </div>
              <div className="sm:col-span-2 lg:col-span-4">
                <p className="text-sm font-medium text-foreground">
                  Pickup order: {route.stops.filter((stop) => stop.type === 'pickup').map((stop) => stop.farmer_name || 'Supplier').join(' → ')}
                </p>
                {route.vehicle_capacity_kg !== null && (
                  <p className="text-xs text-muted-foreground">
                    Vehicle capacity snapshot: {route.vehicle_capacity_kg} kg
                  </p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">{route.inspection_time_assumption}</p>
                <p className="mt-1 text-xs text-muted-foreground">{route.duration_assumption}</p>
                <p className="mt-1 text-xs text-muted-foreground">{route.distance_methodology}</p>
              </div>
            </CardContent>
          </Card>

          <Card className="border border-border bg-card-bg">
            <CardHeader className="border-b border-border">
              <CardTitle className="flex items-center gap-2 text-base text-foreground">
                <MapPin className="h-4 w-4 text-primary" />
                2. Pickup and verification locations
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4">
              <ol className="space-y-3">
                {route.stops.map((stop) => (
                  <li key={`${stop.type}-${stop.sequence}-${stop.farmer_id || stop.buyer_id || stop.verification_point_id}`} className="flex gap-3">
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                      stop.type === 'delivery' ? 'bg-emerald-700 text-white'
                        : stop.type === 'verification' ? 'bg-amber-700 text-white'
                          : 'bg-primary text-white'
                    }`}>
                      {stop.type === 'verification' ? 'V' : stop.sequence}
                    </span>
                    <div className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated/50 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            {stop.type === 'pickup' ? 'Supplier pickup'
                              : stop.type === 'verification' ? 'Physical verification center'
                                : 'Buyer delivery'}
                          </p>
                          <h2 className="mt-1 break-words font-semibold text-foreground">
                            {stop.type === 'pickup' ? stop.farmer_name
                              : stop.type === 'verification' ? stop.verification_point_name
                                : stop.buyer_name}
                          </h2>
                          <p className="mt-1 break-words text-sm text-muted-foreground">{locationText(stop)}</p>
                          <p className="mt-1 font-mono text-xs text-muted-foreground">
                            {stop.location.lat.toFixed(5)}, {stop.location.lng.toFixed(5)}
                          </p>
                          {stop.type === 'pickup' && (
                            <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                              {stop.products.map((product, index) => (
                                <li key={`${product.product_name}-${product.variety || ''}-${index}`}>
                                  {product.product_name}{product.variety ? ` (${product.variety})` : ''}: {product.quantity.toLocaleString()} {product.unit}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        <div className="text-right">
                          <p className="font-mono text-sm font-semibold text-foreground">
                            {formatQuantities(stop.quantity_by_unit)}
                          </p>
                          {stop.type === 'pickup' && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              Cumulative load: {stop.cumulative_load_kg === null
                                ? 'unknown weight'
                                : `${stop.cumulative_load_kg.toLocaleString()} kg`}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>

          <Card className="border border-border bg-card-bg">
            <CardHeader className="border-b border-border">
              <CardTitle className="text-base text-foreground">3. Interactive geographic route map</CardTitle>
            </CardHeader>
            <CardContent className="min-w-0 p-4">
              <RouteMap
                stops={route.stops}
                routeGeometry={route.routing_method === 'road' ? route.route_geometry : null}
                verificationSnapshot={verificationSnapshot}
                verificationPoint={route.verification_point
                  ? {
                    id: route.verification_point.id,
                    name: route.verification_point.name,
                    address: route.verification_point.address,
                    location: route.verification_point.location,
                    afterSequence: route.verification_point.insertion_after_sequence,
                  }
                  : null}
              />
              {user?.role === 'admin' && order?.status === 'ready_for_pickup'
                  && !route.historical && !route.verification_point && (
                  <p className="mt-2 text-sm text-muted-foreground" role="status">
                    No active verification point assigned to this dispatcher was selected. The verification form defaults to the farmer pickup location.
                  </p>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                Road geometry is an OSRM estimate, not live traffic or vehicle tracking. If routing is unavailable, the dashed line is a labelled Haversine straight-line fallback.
              </p>
            </CardContent>
          </Card>

          {user?.role === 'admin' && order?.status === 'ready_for_pickup' && !route.historical && (
            <div id="physical-verification">
              <ConsignmentVerification
                orderId={order.id}
                buyerName={order.buyer_name}
                route={route}
                onCompleteChange={handleVerificationCompleteChange}
                onAssignmentChange={handleAssignmentChange}
              />
            </div>
          )}

          {order && !['shipped', 'delivered'].includes(order.status) && (
            <Card className="border border-border bg-card-bg">
              <CardHeader className="border-b border-border">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base text-foreground">
                    5. Vehicle capacity validation
                  </CardTitle>
                  {user?.role === 'admin' && order.status === 'ready_for_pickup' && (
                    <Badge variant={route.capacity_status === 'within_capacity' ? 'success' : route.capacity_status === 'exceeded' ? 'danger' : 'warning'}>
                      {route.capacity_status === 'within_capacity' ? 'Validated'
                        : route.capacity_status === 'exceeded' ? 'Over capacity' : 'Pending validation'}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
                  {user?.role === 'admin' && (
                    <Input
                      label={order.status === 'ready_for_pickup'
                        ? 'Final vehicle capacity (kg), required for dispatch'
                        : 'Optional planning vehicle capacity (kg)'}
                      type="number"
                      min="1"
                      max="100000"
                      value={capacityKg}
                      onChange={(event) => setCapacityKg(event.target.value)}
                      required={order.status === 'ready_for_pickup'}
                    />
                  )}
                  <Button variant="primary" size="sm" onClick={() => void calculateRoute(order)} isLoading={loading}>
                    <RotateCw className="mr-1.5 h-4 w-4" />
                    {user?.role === 'admin' && order.status === 'ready_for_pickup'
                      ? capacityKg.trim() === '' ? 'View route and physical verification' : 'Validate final route'
                      : 'View preliminary route'}
                  </Button>
                </div>
                <p className="max-w-xl text-xs text-muted-foreground">
                  {user?.role === 'admin'
                    ? order.status === 'ready_for_pickup'
                      ? 'Check the actual vehicle. Capacity validation does not authorize dispatch; all supplier allocations must also pass physical verification.'
                      : 'Preliminary route only. Final capacity, physical verification, and dispatch remain administrator-only.'
                    : 'Buyer route preview only; vehicle capacity, verification approval, and final dispatch are reserved for administrators.'}
                </p>
              </CardContent>
            </Card>
          )}

          {user?.role === 'admin' && order?.status === 'ready_for_pickup' && !route.historical && (
            <Card className="border border-border bg-card-bg">
              <CardHeader className="border-b border-border">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base text-foreground">6. Final dispatch confirmation</CardTitle>
                  <Badge variant={verificationComplete && route.capacity_status === 'within_capacity' ? 'success' : 'warning'}>
                    {verificationComplete && route.capacity_status === 'within_capacity' ? 'Ready to confirm' : 'Blocked'}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">
                  Confirm only after the actual vehicle and capacity are checked and every allocation is physically verified. Inspection time is additional to estimated travel time.
                </p>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleDispatch}
                  isLoading={dispatching}
                  disabled={dispatching || route.capacity_status !== 'within_capacity' || !verificationComplete}
                >
                  <Truck className="mr-1.5 h-4 w-4" />
                  Confirm dispatch
                </Button>
              </CardContent>
            </Card>
          )}

          <Card className="border border-border bg-card-bg">
            <CardHeader className="border-b border-border">
              <CardTitle className="text-base text-foreground">Route optimization rationale</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 p-4 text-sm text-muted-foreground">
              <p>
                {route.supplier_count === 1
                  ? 'One supplier allocation uses a direct supplier pickup and buyer delivery sequence.'
                  : 'Multiple supplier pickups use a nearest-neighbor sequence, then return to the buyer delivery point.'}
              </p>
              <p>{route.distance_methodology}</p>
              <p>{route.duration_assumption}</p>
            </CardContent>
          </Card>

          <details className="rounded-lg border border-border bg-card-bg p-4">
            <summary className="cursor-pointer font-semibold text-foreground">Raw route manifest data</summary>
            <pre className="mt-3 max-h-96 overflow-auto rounded bg-surface-elevated p-3 text-xs text-muted-foreground">
              {JSON.stringify(route, null, 2)}
            </pre>
          </details>

          {order && ['shipped', 'delivered'].includes(order.status) && (
            <Alert type="info">
              <CheckCircle2 className="mr-2 inline h-4 w-4" />
              Dispatch has already been confirmed for this order.
            </Alert>
          )}

          <div className="flex justify-end">
            <Link href={order ? `/buyer/orders/${order.id}` : backHref}>
              <Button variant="outline" size="sm">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back to order
              </Button>
            </Link>
          </div>

          <section className="dispatch-print" aria-label="Printable dispatch manifest">
            <h1>AgriBridge Dispatch Manifest</h1>
            <p><strong>Order reference:</strong> {route.order_reference}</p>
            <p><strong>Route type:</strong> {route.mode === 'single_supplier_direct_delivery' ? 'Single-supplier direct delivery' : 'Multi-supplier consolidated pickup'}</p>
            <p><strong>Suppliers:</strong> {route.supplier_count} · <strong>Stops:</strong> {route.stop_count}</p>
            <p><strong>Allocated quantities:</strong> {manifestQuantities}</p>
            <p><strong>Estimated straight-line distance:</strong> {route.total_distance_km} km</p>
            <p>{route.distance_methodology}</p>
            <p>{route.duration_assumption}</p>
            <table>
              <thead>
                <tr><th>Sequence</th><th>Stop</th><th>Address</th><th>Coordinates</th><th>Produce / quantity</th><th>Cumulative load</th></tr>
              </thead>
              <tbody>
                {route.stops.map((stop) => (
                  <tr key={`print-${stop.type}-${stop.sequence}-${stop.farmer_id || stop.buyer_id || stop.verification_point_id}`}>
                    <td>{stop.sequence}</td>
                    <td>{stop.type === 'pickup' ? stop.farmer_name : stop.type === 'verification' ? stop.verification_point_name : stop.buyer_name} ({stop.type})</td>
                    <td>{locationText(stop)}</td>
                    <td>{stop.location.lat.toFixed(5)}, {stop.location.lng.toFixed(5)}</td>
                    <td>{stop.products.map((product) => `${product.product_name}${product.variety ? ` (${product.variety})` : ''}: ${product.quantity} ${product.unit}`).join('; ') || formatQuantities(stop.quantity_by_unit)}</td>
                    <td>{stop.type === 'delivery'
                      ? '0 kg (delivered)'
                      : stop.cumulative_load_kg === null
                        ? 'Weight unknown'
                        : `${stop.cumulative_load_kg.toLocaleString()} kg`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </div>
  )
}
