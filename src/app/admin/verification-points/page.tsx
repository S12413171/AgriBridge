'use client'

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { Alert, Button, Card, CardContent, Input, LoadingSpinner } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'
import type { Order } from '@/types/orders'
import { normalizeOrders } from '@/lib/orders/normalize'
import type { OrderRouteEstimate, RouteCoordinates } from '@/lib/logistics/route'
import type { LocationPickerPoint } from '@/components/logistics/location-picker'

const LocationPicker = dynamic(
  () => import('@/components/logistics/location-picker').then((module) => module.LocationPicker),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-lg bg-surface-elevated" /> },
)

interface VerificationPoint {
  id: string
  name: string
  address: string
  location_lat: number
  location_lng: number
  is_active: boolean
  authorized_verifier_id: string
  max_device_distance_km: number
}

interface AuthorizedVerifier {
  id: string
  email: string
}

interface VerificationContextItem {
  order_item_id: string
  farmer_id: string
  farmer_name: string
  product_name: string
  declared_quantity: number
  unit: string
  latest_verification: { decision: string } | null
}

interface SupplierVerificationPointAssignment {
  farmer_id: string
  verification_point_id: string
  name: string
  address: string
  lat: number
  lng: number
  assigned_at: string | null
}

interface VerificationContext {
  order_id: string
  order_reference: string
  items: VerificationContextItem[]
  supplier_assignments: SupplierVerificationPointAssignment[]
}

const newLocationChoice = '__new_verification_point__'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOrderRoute(value: unknown): value is OrderRouteEstimate {
  return isRecord(value)
    && typeof value.order_id === 'string'
    && typeof value.order_reference === 'string'
    && typeof value.total_distance_km === 'number'
    && Array.isArray(value.stops)
}

interface RoutePreviewAssignment {
  farmer_id: string
  verification_point_id?: string
  name?: string
  address?: string
  lat?: number
  lng?: number
}

export default function VerificationPointsPage() {
  const { user, loading: authLoading } = useAuth()
  const [points, setPoints] = useState<VerificationPoint[]>([])
  const [orders, setOrders] = useState<Order[]>([])
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [verificationContext, setVerificationContext] = useState<VerificationContext | null>(null)
  const [route, setRoute] = useState<OrderRouteEstimate | null>(null)
  const [assignmentChoices, setAssignmentChoices] = useState<Record<string, string>>({})
  const [bulkPointId, setBulkPointId] = useState('')
  const [newAssignmentTarget, setNewAssignmentTarget] = useState('all')
  const [orderLoading, setOrderLoading] = useState(false)
  const [assignmentSaving, setAssignmentSaving] = useState(false)
  const [routePreviewing, setRoutePreviewing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [verifiers, setVerifiers] = useState<AuthorizedVerifier[]>([])
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [location, setLocation] = useState<RouteCoordinates | null>(null)
  const [verifierId, setVerifierId] = useState('')
  const [maxDeviceDistanceKm, setMaxDeviceDistanceKm] = useState('1')
  const [editingId, setEditingId] = useState('')
  const orderLoadRequestRef = useRef(0)
  const routePreviewRequestRef = useRef(0)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [pointsResponse, verifiersResponse, ordersResponse] = await Promise.all([
        fetch('/api/logistics/verification-points', { cache: 'no-store' }),
        fetch('/api/admin/authorized-verifiers', { cache: 'no-store' }),
        fetch('/api/orders', { cache: 'no-store' }),
      ])
      const [pointsPayload, verifiersPayload, ordersPayload] = await Promise.all([
        pointsResponse.json().catch(() => null),
        verifiersResponse.json().catch(() => null),
        ordersResponse.json().catch(() => null),
      ])
      if (!pointsResponse.ok) throw new Error(isRecord(pointsPayload) && typeof pointsPayload.error === 'string'
        ? pointsPayload.error
        : 'Unable to load verification points.')
      if (!verifiersResponse.ok) throw new Error(isRecord(verifiersPayload) && typeof verifiersPayload.error === 'string'
        ? verifiersPayload.error
        : 'Unable to load authorized administrators.')
      if (!ordersResponse.ok) throw new Error(isRecord(ordersPayload) && typeof ordersPayload.error === 'string'
        ? ordersPayload.error
        : 'Unable to load eligible orders.')
      if (!Array.isArray(pointsPayload) || !Array.isArray(verifiersPayload)) {
        throw new Error('Verification point data is invalid.')
      }
      const eligibleOrders = normalizeOrders(ordersPayload).filter((order) =>
        order.status === 'ready_for_pickup' && order.items.length > 0,
      )
      const loadedVerifiers = verifiersPayload as AuthorizedVerifier[]
      setPoints(pointsPayload as VerificationPoint[])
      setVerifiers(loadedVerifiers)
      if (user?.id && loadedVerifiers.some((verifier) => verifier.id === user.id)) {
        setVerifierId(user.id)
      }
      setOrders(eligibleOrders)
      setSelectedOrderId((current) => {
        if (eligibleOrders.some((order) => order.id === current)) return current
        const requested = new URLSearchParams(window.location.search).get('order_id')
        return eligibleOrders.find((order) => order.id === requested)?.id || eligibleOrders[0]?.id || ''
      })
      if (loadedVerifiers.length === 1) setVerifierId(loadedVerifiers[0].id)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load verification points.')
    } finally {
      setLoading(false)
    }
  }, [user])

  const supplierGroups = useMemo(() => {
    const groups = new Map<string, {
      farmerId: string
      farmerName: string
      items: VerificationContextItem[]
      canAssign: boolean
    }>()
    for (const item of verificationContext?.items ?? []) {
      const group = groups.get(item.farmer_id) || {
        farmerId: item.farmer_id,
        farmerName: item.farmer_name,
        items: [],
        canAssign: true,
      }
      group.items.push(item)
      if (item.latest_verification) group.canAssign = false
      groups.set(item.farmer_id, group)
    }
    return Array.from(groups.values())
  }, [verificationContext])

  const loadOrderContext = useCallback(async (orderId: string) => {
    const requestId = ++orderLoadRequestRef.current
    routePreviewRequestRef.current += 1
    setRoutePreviewing(false)
    if (!orderId) {
      setVerificationContext(null)
      setRoute(null)
      setAssignmentChoices({})
      setOrderLoading(false)
      return
    }
    setOrderLoading(true)
    setVerificationContext(null)
    setRoute(null)
    setAssignmentChoices({})
    setError('')
    try {
      const [contextResponse, routeResponse] = await Promise.all([
        fetch(`/api/logistics/verifications?order_id=${encodeURIComponent(orderId)}`, { cache: 'no-store' }),
        fetch('/api/ai/route-optimization', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: orderId, vehicle_capacity_kg: null }),
        }),
      ])
      const [contextPayload, routePayload] = await Promise.all([
        contextResponse.json().catch(() => null),
        routeResponse.json().catch(() => null),
      ])
      if (requestId !== orderLoadRequestRef.current) return
      if (!contextResponse.ok) throw new Error(isRecord(contextPayload) && typeof contextPayload.error === 'string'
        ? contextPayload.error
        : 'Unable to load supplier verification assignments.')
      if (!routeResponse.ok) throw new Error(isRecord(routePayload) && typeof routePayload.error === 'string'
        ? routePayload.error
        : 'Unable to load this order route.')
      if (!isRecord(contextPayload) || typeof contextPayload.order_id !== 'string'
        || typeof contextPayload.order_reference !== 'string'
        || !Array.isArray(contextPayload.items) || !Array.isArray(contextPayload.supplier_assignments)
        || !isOrderRoute(routePayload)) {
        throw new Error('The order verification or route data is invalid.')
      }
      const items = contextPayload.items.filter((item): item is VerificationContextItem =>
        isRecord(item)
        && typeof item.order_item_id === 'string'
        && typeof item.farmer_id === 'string'
        && typeof item.farmer_name === 'string'
        && typeof item.product_name === 'string'
        && typeof item.declared_quantity === 'number'
        && typeof item.unit === 'string',
      ).map((item) => ({
        ...item,
        latest_verification: isRecord(item.latest_verification)
          ? { decision: typeof item.latest_verification.decision === 'string'
            ? item.latest_verification.decision
            : 'unknown' }
          : null,
      }))
      const assignments = contextPayload.supplier_assignments.filter((entry): entry is SupplierVerificationPointAssignment =>
        isRecord(entry)
        && typeof entry.farmer_id === 'string'
        && typeof entry.verification_point_id === 'string'
        && typeof entry.name === 'string'
        && typeof entry.address === 'string'
        && typeof entry.lat === 'number'
        && typeof entry.lng === 'number',
      )
      setVerificationContext({
        order_id: contextPayload.order_id,
        order_reference: contextPayload.order_reference,
        items,
        supplier_assignments: assignments,
      })
      setAssignmentChoices(Object.fromEntries(assignments.map((entry) => [
        entry.farmer_id,
        entry.verification_point_id,
      ])))
      setRoute(routePayload)
    } catch (loadError) {
      if (requestId !== orderLoadRequestRef.current) return
      setVerificationContext(null)
      setRoute(null)
      setError(loadError instanceof Error ? loadError.message : 'Unable to load this order.')
    } finally {
      if (requestId === orderLoadRequestRef.current) setOrderLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(() => loadOrderContext(selectedOrderId))
  }, [loadOrderContext, selectedOrderId])

  const activeAuthorizedPoints = useMemo(
    () => points.filter((point) => point.is_active && point.authorized_verifier_id === user?.id),
    [points, user?.id],
  )

  const previewAssignments = async (choices: Record<string, string>) => {
    if (!selectedOrderId || !route) return
    const requestId = ++routePreviewRequestRef.current
    const selections = supplierGroups.reduce<RoutePreviewAssignment[]>((result, group) => {
      const choice = choices[group.farmerId]
      if (!choice) return result
      if (choice === newLocationChoice) {
        if (!location || !name.trim() || !address.trim()) return result
        result.push({
          farmer_id: group.farmerId,
          name: name.trim(),
          address: address.trim(),
          lat: location.lat,
          lng: location.lng,
        })
        return result
      }
      result.push({ farmer_id: group.farmerId, verification_point_id: choice })
      return result
    }, [])
    setRoutePreviewing(true)
    try {
      const response = await fetch('/api/ai/route-optimization', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: selectedOrderId,
          vehicle_capacity_kg: null,
          preview_assignments: selections,
        }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (requestId !== routePreviewRequestRef.current) return
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string'
        ? payload.error
        : 'Unable to preview this verification route.')
      if (!isOrderRoute(payload)) {
        throw new Error('The route preview response is invalid.')
      }
      setRoute(payload)
    } catch (previewError) {
      if (requestId !== routePreviewRequestRef.current) return
      setError(previewError instanceof Error ? previewError.message : 'Unable to preview this route.')
    } finally {
      if (requestId === routePreviewRequestRef.current) setRoutePreviewing(false)
    }
  }

  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])
  useEffect(() => {
    if (!authLoading && user?.role === 'admin') {
      void refreshRef.current()
    }
  }, [authLoading, user?.role])

  const savePoint = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!location) {
      setError('Select the actual verification location on the map before saving.')
      return
    }
    if (!verifierId) {
      setError('Select an authorized administrator before saving.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    let createdPointId = ''
    let assignmentSaved = false
    try {
      const response = await fetch('/api/logistics/verification-points', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          address,
          location_lat: location?.lat,
          location_lng: location?.lng,
          authorized_verifier_id: editingId ? verifierId
            : selectedOrderId ? user?.id || ''
              : verifierId || user?.id || '',
          max_device_distance_km: Number(maxDeviceDistanceKm),
          ...(editingId ? { id: editingId } : {}),
        }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string'
        ? payload.error
        : 'Unable to save the verification point.')
      if (!isRecord(payload) || typeof payload.id !== 'string') {
        throw new Error('The saved verification point response is invalid.')
      }
      createdPointId = payload.id
      if (selectedOrderId && !editingId) {
        const targetGroups = supplierGroups.filter((group) =>
          group.canAssign && (newAssignmentTarget === 'all' || group.farmerId === newAssignmentTarget),
        )
        if (targetGroups.length === 0) {
          throw new Error('Select at least one unverified supplier allocation for this new point.')
        }
        const assignResponse = await fetch('/api/logistics/verification-assignments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            order_id: selectedOrderId,
            assignments: targetGroups.map((group) => ({
              farmer_id: group.farmerId,
              verification_point_id: createdPointId,
            })),
          }),
        })
        const assignmentPayload: unknown = await assignResponse.json().catch(() => null)
        if (!assignResponse.ok) {
          throw new Error(isRecord(assignmentPayload) && typeof assignmentPayload.error === 'string'
            ? assignmentPayload.error
            : 'The point was registered but could not be assigned.')
        }
        assignmentSaved = true
      }
      setName('')
      setAddress('')
      setLocation(null)
      setMaxDeviceDistanceKm('1')
      setEditingId('')
      if (assignmentSaved) setAssignmentChoices((current) => ({
        ...current,
        ...Object.fromEntries(
          supplierGroups
            .filter((group) => group.canAssign
              && (newAssignmentTarget === 'all' || group.farmerId === newAssignmentTarget))
            .map((group) => [group.farmerId, createdPointId]),
        ),
      }))
      setNotice(assignmentSaved
        ? 'Verification point registered and assigned. Physical verification is still required.'
        : 'Verification point registered.')
      await refresh()
      if (selectedOrderId && assignmentSaved) await loadOrderContext(selectedOrderId)
    } catch (saveError) {
      let cleanupFailed = false
      if (createdPointId && !assignmentSaved) {
        try {
          const cleanupResponse = await fetch('/api/logistics/verification-points', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'deactivate', id: createdPointId }),
          })
          if (!cleanupResponse.ok) {
            cleanupFailed = true
            console.error('Unable to deactivate a verification point after assignment failure:', createdPointId)
          }
        } catch (cleanupError) {
          cleanupFailed = true
          console.error('Unable to deactivate a verification point after assignment failure:', cleanupError)
        }
      }
      const message = saveError instanceof Error ? saveError.message : 'Unable to save the verification point.'
      setError(cleanupFailed
        ? `${message} The new point could not be deactivated; review it in the verification-points list.`
        : message)
    } finally {
      setSaving(false)
    }
  }

  const saveExistingAssignments = async () => {
    if (!selectedOrderId) return
    const assignments = supplierGroups.flatMap((group) => {
      const pointId = assignmentChoices[group.farmerId]
      return group.canAssign && pointId && pointId !== newLocationChoice
        ? [{ farmer_id: group.farmerId, verification_point_id: pointId }]
        : []
    })
    if (assignments.length === 0) {
      setError('Choose an active verification point for at least one unverified supplier.')
      return
    }
    setAssignmentSaving(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/logistics/verification-assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: selectedOrderId, assignments }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string'
        ? payload.error
        : 'Unable to save verification-point assignments.')
      setNotice('Verification point assignments saved. Physical verification is still required.')
      await loadOrderContext(selectedOrderId)
    } catch (assignmentError) {
      setError(assignmentError instanceof Error
        ? assignmentError.message
        : 'Unable to save verification-point assignments.')
    } finally {
      setAssignmentSaving(false)
    }
  }

  const applyBulkPoint = () => {
    if (!bulkPointId) {
      setError('Select an active verification point to apply to suppliers.')
      return
    }
    const nextChoices = { ...assignmentChoices }
    supplierGroups.filter((group) => group.canAssign).forEach((group) => {
      nextChoices[group.farmerId] = bulkPointId
    })
    setAssignmentChoices(nextChoices)
    setError('')
    void previewAssignments(nextChoices)
  }

  const previewNewLocation = () => {
    if (!location || !name.trim() || !address.trim()) {
      setError('Enter the point name and full address, then select its real map location.')
      return
    }
    const targetGroups = supplierGroups.filter((group) =>
      group.canAssign && (newAssignmentTarget === 'all' || group.farmerId === newAssignmentTarget),
    )
    if (targetGroups.length === 0) {
      setError('Select at least one unverified supplier allocation.')
      return
    }
    const nextChoices = { ...assignmentChoices }
    targetGroups.forEach((group) => {
      nextChoices[group.farmerId] = newLocationChoice
    })
    setAssignmentChoices(nextChoices)
    setError('')
    void previewAssignments(nextChoices)
  }

  const updateSupplierPoint = (farmerId: string, pointId: string) => {
    const nextChoices = { ...assignmentChoices, [farmerId]: pointId }
    setAssignmentChoices(nextChoices)
    setError('')
    void previewAssignments(nextChoices)
  }

  const setActive = async (point: VerificationPoint) => {
    setError('')
    try {
      const response = await fetch('/api/logistics/verification-points', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: point.is_active ? 'deactivate' : 'activate', id: point.id }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string'
        ? payload.error
        : 'Unable to update the verification point.')
      await refresh()
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Unable to update the verification point.')
    }

  }

  const editPoint = (point: VerificationPoint) => {
    setEditingId(point.id)
    setName(point.name)
    setAddress(point.address)
    setLocation({ lat: point.location_lat, lng: point.location_lng })
    setVerifierId(point.authorized_verifier_id)
    setMaxDeviceDistanceKm(String(point.max_device_distance_km ?? 1))
    setNotice('')
  }

  if (authLoading || loading) {
    return <div className="flex min-h-64 items-center justify-center"><LoadingSpinner size="lg" /></div>
  }
  if (user?.role !== 'admin') return <Alert type="error">Administrator access is required to manage verification points.</Alert>

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-6">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
        <div>
          <h1 className="text-2xl font-bold font-display text-foreground">Verification points</h1>
          <p className="mt-1 text-sm text-muted-foreground">Register real collection or inspection sites and assign an authorized administrator.</p>
        </div>
        <Link href="/admin/dispatch"><Button variant="outline" size="sm">Back to dispatch</Button></Link>
      </header>
      {error && <Alert type="error" onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert type="success" onClose={() => setNotice('')}>{notice}</Alert>}

      <Card className="border border-border bg-card-bg">
        <CardContent className="space-y-4 p-5">
          <label htmlFor="verification-order" className="block text-sm font-semibold text-foreground">
            Select order for verification-point assignment
            <select
              id="verification-order"
              value={selectedOrderId}
              onChange={(event) => {
                setSelectedOrderId(event.target.value)
                setNewAssignmentTarget('all')
              }}
              className="mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="">Select an eligible order</option>
              {orders.map((order) => (
                <option key={order.id} value={order.id}>
                  {order.order_reference || order.id} · {order.buyer_name} · Ready for Pickup
                </option>
              ))}
            </select>
          </label>
          {orders.length === 0 && (
            <p className="text-sm text-muted-foreground">No orders are currently ready for physical verification or pickup.</p>
          )}
          {selectedOrderId && (
            <>
              {orderLoading ? (
                <div className="flex min-h-32 items-center justify-center"><LoadingSpinner /></div>
              ) : verificationContext && route ? (
                <>
                  <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div><p className="text-xs text-muted-foreground">Order reference</p><p className="font-semibold text-foreground">{verificationContext.order_reference}</p></div>
                    <div><p className="text-xs text-muted-foreground">Buyer delivery</p><p className="font-semibold text-foreground">{route.stops.find((stop) => stop.type === 'delivery')?.buyer_name || 'Buyer'}</p></div>
                    <div><p className="text-xs text-muted-foreground">Route distance / duration</p><p className="font-semibold text-foreground">{route.total_distance_km.toFixed(1)} km · {Math.round(route.estimated_duration_minutes)} min</p></div>
                    <div><p className="text-xs text-muted-foreground">Route source</p><p className="font-semibold text-foreground">{route.routing_method === 'road' ? 'OSRM road estimate' : 'Straight-line fallback'}</p></div>
                    <div className="sm:col-span-2 lg:col-span-4">
                      <p className="text-xs text-muted-foreground">Produce and quantity</p>
                      <p className="font-semibold text-foreground">
                        {route.stops.filter((stop) => stop.type === 'pickup').flatMap((stop) => stop.products)
                          .map((product) => `${product.product_name}${product.variety ? ` (${product.variety})` : ''}: ${product.quantity.toLocaleString()} ${product.unit}`)
                          .join(' · ') || 'Allocation details unavailable'}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3 border-t border-border pt-4">
                    <h2 className="font-semibold text-foreground">Supplier allocation assignments</h2>
                    {supplierGroups.map((group) => {
                      const current = verificationContext.supplier_assignments.find(
                        (assignment) => assignment.farmer_id === group.farmerId,
                      )
                      const quantitySummary = group.items
                        .map((item) => `${item.product_name}: ${item.declared_quantity.toLocaleString()} ${item.unit}`)
                        .join(' · ')
                      return (
                        <div key={group.farmerId} className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-[1fr_1fr]">
                          <div>
                            <p className="font-semibold text-foreground">{group.farmerName}</p>
                            <p className="text-xs text-muted-foreground">{quantitySummary}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              Current assignment: {current ? `${current.name} · ${current.address}` : 'Not assigned'}
                            </p>
                          </div>
                          <label className="text-xs font-medium text-foreground">
                            Assign this supplier
                            <select
                              value={assignmentChoices[group.farmerId] || ''}
                              disabled={!group.canAssign || assignmentSaving}
                              onChange={(event) => updateSupplierPoint(group.farmerId, event.target.value)}
                              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground disabled:opacity-60"
                            >
                              <option value="">No change / select a point</option>
                              {activeAuthorizedPoints.map((point) => (
                                <option key={point.id} value={point.id}>{point.name} · {point.address}</option>
                              ))}
                              <option value={newLocationChoice}>Use new map location below</option>
                            </select>
                            {!group.canAssign && (
                              <span className="mt-1 block text-xs text-muted-foreground">
                                This allocation has verification history; its assignment cannot be changed.
                              </span>
                            )}
                          </label>
                        </div>
                      )
                    })}
                    {supplierGroups.length > 1 && (
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="min-w-60 flex-1 text-xs font-medium text-foreground">
                          Apply one point to all unverified suppliers
                          <select
                            value={bulkPointId}
                            onChange={(event) => setBulkPointId(event.target.value)}
                            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                          >
                            <option value="">Select a point</option>
                            {activeAuthorizedPoints.map((point) => (
                              <option key={point.id} value={point.id}>{point.name}</option>
                            ))}
                          </select>
                        </label>
                        <Button type="button" variant="outline" onClick={applyBulkPoint} disabled={assignmentSaving}>
                          Apply to all
                        </Button>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => void saveExistingAssignments()}
                        isLoading={assignmentSaving}
                        disabled={assignmentSaving || supplierGroups.length === 0}
                      >
                        Save &amp; Assign Verification Point
                      </Button>
                      {routePreviewing && <span className="text-xs text-muted-foreground">Updating OSRM route preview…</span>}
                      <Link
                        href={`/admin/dispatch?order_id=${encodeURIComponent(selectedOrderId)}#physical-verification`}
                        className="text-sm font-semibold text-primary underline"
                      >
                        Continue to physical verification
                      </Link>
                    </div>
                  </div>

                </>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card className="border border-border bg-card-bg">
        <CardContent className="p-5">
          <form onSubmit={savePoint} className="grid gap-4 sm:grid-cols-2">
            <Input label="Point name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={150} />
            <Input label="Full address" value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={500} />
            {selectedOrderId && supplierGroups.some((group) => group.canAssign) && (
              <label className="text-sm font-medium text-foreground sm:col-span-2">
                Assign this new location to
                <select
                  value={newAssignmentTarget}
                  onChange={(event) => setNewAssignmentTarget(event.target.value)}
                  className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="all">All unverified supplier allocations</option>
                  {supplierGroups.filter((group) => group.canAssign).map((group) => (
                    <option key={group.farmerId} value={group.farmerId}>{group.farmerName}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="space-y-2 sm:col-span-2">
              <p className="text-sm font-semibold text-foreground">
                {route ? 'Select the real inspection location and preview its route' : 'Select the real inspection location'}
              </p>
              <LocationPicker
                value={location}
                onChange={setLocation}
                points={points as LocationPickerPoint[]}
                routeStops={route?.stops}
                routeGeometry={route?.routing_method === 'road' ? route.route_geometry : null}
                selectionKind={selectedOrderId ? 'verification' : 'pickup'}
                onAddressSuggestion={(suggestion) => {
                  if (!address.trim()) setAddress(suggestion)
                }}
              />
              {selectedOrderId && (
                <Button type="button" variant="outline" onClick={previewNewLocation} disabled={!route || routePreviewing}>
                  Preview new location on route
                </Button>
              )}
            </div>
            <div>
              <label htmlFor="verification-point-verifier" className="mb-1 block text-sm font-medium text-foreground">
                Authorized administrator
              </label>
              <select
                id="verification-point-verifier"
                value={verifierId}
                onChange={(event) => setVerifierId(event.target.value)}
                disabled={Boolean(selectedOrderId)}
                required
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="" disabled>Select an administrator</option>
                {verifiers.map((verifier) => (
                  <option key={verifier.id} value={verifier.id}>{verifier.email}</option>
                ))}
              </select>
            </div>
            <Input label="Maximum device distance (km)" type="number" step="0.001" min="0.001" max="100" value={maxDeviceDistanceKm} onChange={(event) => setMaxDeviceDistanceKm(event.target.value)} required />
            <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
              <Button type="submit" variant="primary" isLoading={saving}>
                {editingId ? 'Save verification point'
                  : selectedOrderId ? 'Save & Assign Verification Point'
                    : 'Register verification point'}
              </Button>
              {!location && <span className="text-xs text-muted-foreground">Select a point on the map before saving.</span>}
              {editingId && <Button type="button" variant="outline" onClick={() => {
                setEditingId('')
                setName('')
                setAddress('')
                setLocation(null)
                setVerifierId(user.id)
                setMaxDeviceDistanceKm('1')
              }}>Cancel edit</Button>}
            </div>
          </form>
        </CardContent>
      </Card>

      {points.length === 0 ? (
        <Card className="border border-border bg-card-bg">
          <CardContent className="p-6 text-center text-sm text-muted-foreground">No verification points are registered yet. Authorized verification can still be recorded at a farmer pickup location.</CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {points.map((point) => (
            <Card key={point.id} className="border border-border bg-card-bg">
              <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
                <div>
                  <p className="font-semibold text-foreground">{point.name}</p>
                  <p className="text-sm text-muted-foreground">{point.address}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {point.location_lat.toFixed(5)}, {point.location_lng.toFixed(5)} · {
                      verifiers.find((verifier) => verifier.id === point.authorized_verifier_id)?.email
                      || 'Authorized administrator'
                    }
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => editPoint(point)}>Edit</Button>
                  <Button variant={point.is_active ? 'outline' : 'success'} size="sm" onClick={() => void setActive(point)}>
                    {point.is_active ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
