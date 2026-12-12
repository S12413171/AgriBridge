'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import dynamic from 'next/dynamic'
import { Alert, Card, CardContent, LoadingSpinner } from '@/components/ui'
import { normalizeOrders } from '@/lib/orders/normalize'
import type { Order } from '@/types/orders'
import type { OrderRouteEstimate } from '@/lib/logistics/route'
import { fetchSavedHistoricalRoute } from '@/lib/logistics/historical-route'
import { formatOrderStatus } from '@/types/orders'

const RouteMap = dynamic(
  () => import('@/components/logistics/route-map').then((module) => module.RouteMap),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-lg bg-surface-elevated" /> },
)

export default function AdminOrderDetailPage() {
  const params = useParams<{ id: string }>()
  const [order, setOrder] = useState<Order | null>(null)
  const [route, setRoute] = useState<OrderRouteEstimate | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadOrder = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/orders', { cache: 'no-store' })
      if (!response.ok) throw new Error('Unable to load order records.')
      const payload: unknown = await response.json()
      const foundOrder = normalizeOrders(payload).find((candidate) =>
        candidate.id.toLowerCase() === params.id.toLowerCase(),
      )
      if (!foundOrder) {
        setOrder(null)
        setRoute(null)
        setError('Order not found or unavailable.')
        return
      }

      setOrder(foundOrder)
      if (foundOrder.status === 'shipped' || foundOrder.status === 'delivered') {
        const { route: savedRoute, error: routeError } = await fetchSavedHistoricalRoute(foundOrder.id)
        if (routeError) console.error('Admin historical route fetch failed:', routeError)
        setRoute(savedRoute)
      } else {
        setRoute(null)
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load order records.')
      setOrder(null)
      setRoute(null)
    } finally {
      setLoading(false)
    }
  }, [params.id])

  useEffect(() => {
    void Promise.resolve().then(loadOrder)
  }, [loadOrder])

  if (loading) {
    return <div className="flex min-h-64 items-center justify-center"><LoadingSpinner size="lg" /></div>
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link href="/admin/dashboard" className="text-sm text-primary hover:underline">Back to admin dashboard</Link>
          <h1 className="mt-2 text-2xl font-bold text-foreground">Order details</h1>
          {order && <p className="mt-1 text-sm text-muted-foreground">{order.order_reference || order.id}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/dispatch" className="rounded-md border border-border px-3 py-2 text-sm text-foreground hover:bg-card-hover">
            Dispatch operations
          </Link>
          <Link href="/admin/verification-points" className="rounded-md border border-border px-3 py-2 text-sm text-foreground hover:bg-card-hover">
            Verification points
          </Link>
        </div>
      </header>

      {error && <Alert type="error">{error}</Alert>}
      {!order ? null : (
        <>
          <Card className="border border-border bg-card-bg">
            <CardContent className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
              <div><p className="text-xs text-muted-foreground">Buyer</p><p className="mt-1 font-semibold text-foreground">{order.buyer_name}</p></div>
              <div><p className="text-xs text-muted-foreground">Status</p><p className="mt-1 font-semibold text-foreground">{formatOrderStatus(order.status)}</p></div>
              <div><p className="text-xs text-muted-foreground">Total</p><p className="mt-1 font-semibold text-foreground">₹{order.total_amount.toLocaleString()}</p></div>
              <div><p className="text-xs text-muted-foreground">Created</p><p className="mt-1 font-semibold text-foreground">{new Date(order.created_at).toLocaleString()}</p></div>
              <div className="sm:col-span-2 lg:col-span-4">
                <p className="text-xs text-muted-foreground">Delivery destination</p>
                <p className="mt-1 font-semibold text-foreground">{order.delivery_address || 'Address unavailable'}</p>
              </div>
            </CardContent>
          </Card>

          <Card className="border border-border bg-card-bg">
            <CardContent className="space-y-3 p-5">
              <h2 className="text-base font-bold text-foreground">Supplier allocations</h2>
              {order.items.map((item) => (
                <div key={item.id} className="grid gap-1 border-t border-border pt-3 sm:grid-cols-4">
                  <p className="font-semibold text-foreground">{item.product_name}{item.product_variety ? ` · ${item.product_variety}` : ''}</p>
                  <p className="text-sm text-muted-foreground">{item.farmer_name}</p>
                  <p className="text-sm text-muted-foreground">{item.quantity.toLocaleString()} {item.unit} · ₹{item.price_per_unit.toLocaleString()}/{item.unit}</p>
                  <p className="text-sm text-muted-foreground">{formatOrderStatus(item.fulfillment_status || order.status)}</p>
                </div>
              ))}
            </CardContent>
          </Card>

          {order.lifecycle_history && order.lifecycle_history.length > 0 && (
            <Card className="border border-border bg-card-bg">
              <CardContent className="space-y-3 p-5">
                <h2 className="text-base font-bold text-foreground">Status history</h2>
                {order.lifecycle_history.map((event) => (
                  <div key={event.id} className="flex flex-wrap justify-between gap-2 border-t border-border pt-3 text-sm">
                    <span className="font-medium text-foreground">
                      {event.from_status ? `${formatOrderStatus(event.from_status)} → ` : ''}
                      {formatOrderStatus(event.to_status)}
                    </span>
                    <span className="text-muted-foreground">{new Date(event.changed_at).toLocaleString()}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {(order.status === 'shipped' || order.status === 'delivered') && (
            <Card className="border border-border bg-card-bg">
              <CardContent className="space-y-4 p-5">
                <div>
                  <h2 className="text-base font-bold text-foreground">Saved dispatch route</h2>
                  <p className="mt-1 text-sm text-muted-foreground">Historical route snapshot; this view does not recalculate it.</p>
                </div>
                {route ? (
                  <>
                    <p className="text-sm text-foreground">
                      {route.total_distance_km.toFixed(1)} km · {Math.round(route.estimated_duration_minutes)} min · Dispatched {route.dispatch_confirmed_at ? new Date(route.dispatch_confirmed_at).toLocaleString() : 'time unavailable'}
                    </p>
                    {route.stops.length > 0 && (
                      <RouteMap
                        stops={route.stops}
                        routeGeometry={route.route_geometry}
                        verificationSnapshot={route.verification_snapshot}
                        historical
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
                    )}
                  </>
                ) : (
                  <Alert type="info">The historical route snapshot is unavailable; no route has been recalculated.</Alert>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
