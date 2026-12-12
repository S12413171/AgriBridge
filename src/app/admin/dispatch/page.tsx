'use client'

import { useEffect, useState } from 'react'
import { Alert, Button, Card, CardContent, LoadingSpinner } from '@/components/ui'
import { RouteOptimization } from '@/components/ai'
import { useAuth } from '@/hooks/useAuth'
import { normalizeOrders } from '@/lib/orders/normalize'
import type { Order } from '@/types/orders'
import Link from 'next/link'

export default function AdminDispatchPage() {
  const { user, loading: authLoading } = useAuth()
  const [orders, setOrders] = useState<Order[]>([])
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (authLoading) return
    if (user?.role !== 'admin') return

    let active = true
    const loadReadyOrders = async () => {
      try {
        const response = await fetch('/api/orders', { cache: 'no-store' })
        const payload: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          const message = typeof payload === 'object' && payload !== null
            && 'error' in payload && typeof payload.error === 'string'
            ? payload.error
            : 'Unable to load dispatchable orders.'
          throw new Error(message)
        }
        const readyOrders = normalizeOrders(payload).filter((order) => order.status === 'ready_for_pickup')
        if (active) {
          setOrders(readyOrders)
          const requestedOrderId = new URLSearchParams(window.location.search).get('order_id')
          setSelectedOrderId((current) => readyOrders.some((order) => order.id === current)
            ? current
            : readyOrders.find((order) => order.id === requestedOrderId)?.id || readyOrders[0]?.id || '',
          )
        }
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load dispatchable orders.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void loadReadyOrders()
    return () => {
      active = false
    }
  }, [authLoading, user?.role])

  if (authLoading) {
    return <div className="flex min-h-64 items-center justify-center"><LoadingSpinner size="lg" /></div>
  }

  if (user?.role !== 'admin') {
    return <Alert type="error">Administrator access is required to manage dispatch.</Alert>
  }

  if (loading) {
    return <div className="flex min-h-64 items-center justify-center"><LoadingSpinner size="lg" /></div>
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold font-display text-foreground">Dispatch operations</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Only orders whose supplier allocations are all ready for pickup can be dispatched.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/verification-points">
            <Button variant="outline" size="sm">Manage verification points</Button>
          </Link>
          <Link href="/admin/dashboard">
            <Button variant="outline" size="sm">Back to admin dashboard</Button>
          </Link>
        </div>
      </header>

      {error && <Alert type="error" onClose={() => setError('')}>{error}</Alert>}
      {orders.length === 0 ? (
        <Card className="border border-border bg-card-bg">
          <CardContent className="p-8 text-center">
            <p className="font-semibold text-foreground">No orders are ready for dispatch.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Dispatch becomes available after every supplier confirms readiness.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <label className="block max-w-xl text-xs font-semibold text-foreground">
            Select ready order
            <select
              value={selectedOrderId}
              onChange={(event) => setSelectedOrderId(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-sm text-foreground"
            >
              {orders.map((order) => (
                <option key={order.id} value={order.id}>
                  {order.order_reference || 'Reference unavailable'} · {order.items.length} allocation items
                </option>
              ))}
            </select>
          </label>
          {selectedOrderId && (
            <RouteOptimization
              key={selectedOrderId}
              initialOrderId={selectedOrderId}
              backHref="/admin/dispatch"
            />
          )}
        </>
      )}
    </div>
  )
}
