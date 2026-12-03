'use client'

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { Alert, Button, Card, CardContent, Input, LoadingSpinner } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'
import type { RouteCoordinates } from '@/lib/logistics/route'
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export default function VerificationPointsPage() {
  const { user, loading: authLoading } = useAuth()
  const [points, setPoints] = useState<VerificationPoint[]>([])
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

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [pointsResponse, verifiersResponse] = await Promise.all([
        fetch('/api/logistics/verification-points', { cache: 'no-store' }),
        fetch('/api/admin/authorized-verifiers', { cache: 'no-store' }),
      ])
      const [pointsPayload, verifiersPayload] = await Promise.all([
        pointsResponse.json().catch(() => null),
        verifiersResponse.json().catch(() => null),
      ])
      if (!pointsResponse.ok) throw new Error(isRecord(pointsPayload) && typeof pointsPayload.error === 'string'
        ? pointsPayload.error
        : 'Unable to load verification points.')
      if (!verifiersResponse.ok) throw new Error(isRecord(verifiersPayload) && typeof verifiersPayload.error === 'string'
        ? verifiersPayload.error
        : 'Unable to load authorized administrators.')
      if (!Array.isArray(pointsPayload) || !Array.isArray(verifiersPayload)) {
        throw new Error('Verification point data is invalid.')
      }
      const loadedVerifiers = verifiersPayload as AuthorizedVerifier[]
      setPoints(pointsPayload as VerificationPoint[])
      setVerifiers(loadedVerifiers)
      if (loadedVerifiers.length === 1) setVerifierId(loadedVerifiers[0].id)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load verification points.')
    } finally {
      setLoading(false)
    }
  }, [])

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
    try {
      const response = await fetch('/api/logistics/verification-points', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          address,
          location_lat: location?.lat,
          location_lng: location?.lng,
          authorized_verifier_id: verifierId || user?.id || '',
          max_device_distance_km: Number(maxDeviceDistanceKm),
          ...(editingId ? { id: editingId } : {}),
        }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string'
        ? payload.error
        : 'Unable to save the verification point.')
      setName('')
      setAddress('')
      setLocation(null)
      setMaxDeviceDistanceKm('1')
      setEditingId('')
      setNotice('Verification point registered.')
      await refresh()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save the verification point.')
    } finally {
      setSaving(false)
    }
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
        <CardContent className="p-5">
          <form onSubmit={savePoint} className="grid gap-4 sm:grid-cols-2">
            <Input label="Point name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={150} />
            <Input label="Full address" value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={500} />
            <div className="space-y-2 sm:col-span-2">
              <p className="text-sm font-semibold text-foreground">Select the real inspection location</p>
              <LocationPicker
                value={location}
                onChange={setLocation}
                points={points as LocationPickerPoint[]}
                onAddressSuggestion={(suggestion) => {
                  if (!address.trim()) setAddress(suggestion)
                }}
              />
            </div>
            <div>
              <label htmlFor="verification-point-verifier" className="mb-1 block text-sm font-medium text-foreground">
                Authorized administrator
              </label>
              <select
                id="verification-point-verifier"
                value={verifierId}
                onChange={(event) => setVerifierId(event.target.value)}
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
                {editingId ? 'Save verification point' : 'Register verification point'}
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
