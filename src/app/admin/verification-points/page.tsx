'use client'

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Alert, Button, Card, CardContent, Input, LoadingSpinner } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'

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
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [latitude, setLatitude] = useState('')
  const [longitude, setLongitude] = useState('')
  const [verifierId, setVerifierId] = useState('')
  const [maxDeviceDistanceKm, setMaxDeviceDistanceKm] = useState('1')
  const [editingId, setEditingId] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch('/api/logistics/verification-points', { cache: 'no-store' })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string'
        ? payload.error
        : 'Unable to load verification points.')
      if (!Array.isArray(payload)) throw new Error('Verification point response is invalid.')
      setPoints(payload as VerificationPoint[])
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
          location_lat: Number(latitude),
          location_lng: Number(longitude),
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
      setLatitude('')
      setLongitude('')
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
    setLatitude(String(point.location_lat))
    setLongitude(String(point.location_lng))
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
          <form onSubmit={savePoint} className="grid gap-3 sm:grid-cols-2">
            <Input label="Point name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={150} />
            <Input label="Full address" value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={500} />
            <Input label="Latitude" type="number" step="any" min="-90" max="90" value={latitude} onChange={(event) => setLatitude(event.target.value)} required />
            <Input label="Longitude" type="number" step="any" min="-180" max="180" value={longitude} onChange={(event) => setLongitude(event.target.value)} required />
            <Input label="Authorized verifier user ID (admin)" value={verifierId} onChange={(event) => setVerifierId(event.target.value)} required />
            <Input label="Maximum device distance (km)" type="number" step="0.001" min="0.001" max="100" value={maxDeviceDistanceKm} onChange={(event) => setMaxDeviceDistanceKm(event.target.value)} required />
            <div className="flex items-end">
              <Button type="submit" variant="primary" isLoading={saving}>
                {editingId ? 'Save verification point' : 'Register verification point'}
              </Button>
              {editingId && <Button type="button" variant="outline" onClick={() => {
                setEditingId('')
                setName('')
                setAddress('')
                setLatitude('')
                setLongitude('')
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
                    {point.location_lat}, {point.location_lng} · verifier {point.authorized_verifier_id}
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
