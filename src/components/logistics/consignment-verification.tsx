'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, Input } from '@/components/ui'
import { routeInsertionStops, selectVerificationPoint, type OrderRouteEstimate } from '@/lib/logistics/route'
import {
  parseHistoricalQualityAssessment,
  type HistoricalQualityAssessment,
} from '@/lib/logistics/verification-evidence'
import { QualityAssessmentStatus } from '@/components/quality/quality-assessment'
import { qualityAssessmentResponseSchema, type QualityAssessmentResponse } from '@/types/quality'

interface VerificationPoint {
  id: string
  name: string
  address: string
  lat: number
  lng: number
}

interface VerificationRecord {
  id: string
  decision: 'approved' | 'rejected'
  verified_at: string
  verifier_user_id: string
  observed_product_name: string
  measured_quantity: number
  quantity_unit: string
  remarks: string
  evidence_sha256: string
}

interface ResolutionRecord {
  resolution: 'on_hold' | 'replacement_requested' | 'resolved'
  notes: string
  created_at: string
}

interface VerificationItem {
  order_item_id: string
  farmer_id: string
  farmer_name: string
  farmer_address: string | null
  farmer_lat: number | null
  farmer_lng: number | null
  product_id: string
  product_name: string
  variety: string | null
  unit: string
  declared_quantity: number
  product_image_url: string | null
  quality_grade: string | null
  original_quality_assessment: HistoricalQualityAssessment
  latest_verification: VerificationRecord | null
  latest_resolution: ResolutionRecord | null
}

interface VerificationContext {
  order_id: string
  order_reference: string
  status: string
  items: VerificationItem[]
  verification_points: VerificationPoint[]
}

interface ConsignmentVerificationProps {
  orderId: string
  route: OrderRouteEstimate | null
  onCompleteChange: (complete: boolean, approvedAllocations: number, allocationCount: number) => void
}

type DeviceLocation = { lat: number; lng: number }

const supportedProduce = /(potato|bitter[ -]?gourd|brinjal|eggplant|capsicum|bell[ -]?pepper|onion|pointed[ -]?gourd|parwal|tomato)/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function responseError(payload: unknown, fallback: string): string {
  return isRecord(payload) && typeof payload.error === 'string' ? payload.error : fallback
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseVerificationItem(value: unknown): VerificationItem | null {
  if (!isRecord(value)
    || typeof value.order_item_id !== 'string'
    || typeof value.farmer_id !== 'string'
    || typeof value.farmer_name !== 'string'
    || typeof value.product_id !== 'string'
    || typeof value.product_name !== 'string'
    || typeof value.unit !== 'string'
    || !finiteNumber(value.declared_quantity)) return null

  const latestValue = value.latest_verification
  const latest: VerificationRecord | null = isRecord(latestValue)
    && (latestValue.decision === 'approved' || latestValue.decision === 'rejected')
    && typeof latestValue.id === 'string'
    && typeof latestValue.verified_at === 'string'
    && typeof latestValue.verifier_user_id === 'string'
    && typeof latestValue.observed_product_name === 'string'
    && finiteNumber(latestValue.measured_quantity)
    && typeof latestValue.quantity_unit === 'string'
    && typeof latestValue.remarks === 'string'
    && typeof latestValue.evidence_sha256 === 'string'
    ? {
      id: latestValue.id,
      decision: latestValue.decision,
      verified_at: latestValue.verified_at,
      verifier_user_id: latestValue.verifier_user_id,
      observed_product_name: latestValue.observed_product_name,
      measured_quantity: latestValue.measured_quantity,
      quantity_unit: latestValue.quantity_unit,
      remarks: latestValue.remarks,
      evidence_sha256: latestValue.evidence_sha256,
    }
    : null
  const resolutionValue = value.latest_resolution
  const resolution: ResolutionRecord | null = isRecord(resolutionValue)
    && (resolutionValue.resolution === 'on_hold'
      || resolutionValue.resolution === 'replacement_requested'
      || resolutionValue.resolution === 'resolved')
    && typeof resolutionValue.notes === 'string'
    && typeof resolutionValue.created_at === 'string'
    ? {
      resolution: resolutionValue.resolution,
      notes: resolutionValue.notes,
      created_at: resolutionValue.created_at,
    }
    : null

  return {
    order_item_id: value.order_item_id,
    farmer_id: value.farmer_id,
    farmer_name: value.farmer_name,
    farmer_address: typeof value.farmer_address === 'string' ? value.farmer_address : null,
    farmer_lat: finiteNumber(value.farmer_lat) ? value.farmer_lat : null,
    farmer_lng: finiteNumber(value.farmer_lng) ? value.farmer_lng : null,
    product_id: value.product_id,
    product_name: value.product_name,
    variety: typeof value.variety === 'string' ? value.variety : null,
    unit: value.unit,
    declared_quantity: value.declared_quantity,
    product_image_url: typeof value.product_image_url === 'string' ? value.product_image_url : null,
    quality_grade: typeof value.quality_grade === 'string' ? value.quality_grade : null,
    original_quality_assessment: parseHistoricalQualityAssessment(value.original_quality_assessment),
    latest_verification: latest,
    latest_resolution: resolution,
  }
}

function parseVerificationPoint(value: unknown): VerificationPoint | null {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.name !== 'string'
    || typeof value.address !== 'string'
    || !finiteNumber(value.lat) || value.lat < -90 || value.lat > 90
    || !finiteNumber(value.lng) || value.lng < -180 || value.lng > 180) return null
  return { id: value.id, name: value.name, address: value.address, lat: value.lat, lng: value.lng }
}

function defaultPointId(points: VerificationPoint[], route: OrderRouteEstimate | null): string {
  if (route?.verification_point && points.some((point) => point.id === route.verification_point?.id)) {
    return route.verification_point.id
  }
  if (!route || points.length === 0) return 'farmer_pickup'
  const selected = selectVerificationPoint(routeInsertionStops(route), points.map((point) => ({
    ...point,
    location_lat: point.lat,
    location_lng: point.lng,
  })))
  return selected?.id || 'farmer_pickup'
}

function currentPosition(): Promise<DeviceLocation> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('This device does not provide GPS location access.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      (error) => reject(new Error(error.message || 'Device location permission was denied.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  })
}

export function ConsignmentVerification({
  orderId,
  route,
  onCompleteChange,
}: ConsignmentVerificationProps) {
  const [context, setContext] = useState<VerificationContext | null>(null)
  const [loading, setLoading] = useState(true)
  const [workingItem, setWorkingItem] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [files, setFiles] = useState<Record<string, File | undefined>>({})
  const [assessments, setAssessments] = useState<Record<string, QualityAssessmentResponse | undefined>>({})
  const [observedNames, setObservedNames] = useState<Record<string, string>>({})
  const [measuredQuantities, setMeasuredQuantities] = useState<Record<string, string>>({})
  const [qualityNotes, setQualityNotes] = useState<Record<string, string>>({})
  const [remarks, setRemarks] = useState<Record<string, string>>({})
  const [identityMatches, setIdentityMatches] = useState<Record<string, boolean>>({})
  const [locationChoices, setLocationChoices] = useState<Record<string, string>>({})
  const [deviceLocations, setDeviceLocations] = useState<Record<string, DeviceLocation | undefined>>({})
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({})

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`/api/logistics/verifications?order_id=${encodeURIComponent(orderId)}`, {
        cache: 'no-store',
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(responseError(payload, 'Unable to load verification information.'))
      if (!isRecord(payload) || typeof payload.order_id !== 'string'
        || typeof payload.order_reference !== 'string'
        || !Array.isArray(payload.items) || !Array.isArray(payload.verification_points)) {
        throw new Error('Verification information has an invalid format.')
      }
      const items = payload.items.map(parseVerificationItem)
      if (items.some((item) => item === null)) {
        throw new Error('Verification information contains an invalid product allocation.')
      }
      const loaded: VerificationContext = {
        order_id: payload.order_id,
        order_reference: payload.order_reference,
        status: typeof payload.status === 'string' ? payload.status : 'unknown',
        items: items.filter((item): item is VerificationItem => item !== null),
        verification_points: payload.verification_points
          .map(parseVerificationPoint)
          .filter((point): point is VerificationPoint => point !== null),
      }
      setContext(loaded)
      setMeasuredQuantities((current) => Object.fromEntries(loaded.items.map((item) => [
        item.order_item_id,
        current[item.order_item_id] ?? String(item.declared_quantity),
      ])))
      setObservedNames((current) => Object.fromEntries(loaded.items.map((item) => [
        item.order_item_id,
        current[item.order_item_id] ?? item.product_name,
      ])))
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load verification information.')
    } finally {
      setLoading(false)
    }
  }, [orderId])

  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])
  useEffect(() => {
    void refreshRef.current()
  }, [orderId])

  const verificationComplete = useMemo(
    () => Boolean(context?.items.length)
      && context!.items.every((item) => item.latest_verification?.decision === 'approved'),
    [context],
  )
  const approvedAllocationCount = context?.items.filter(
    (item) => item.latest_verification?.decision === 'approved',
  ).length ?? 0
  const allocationCount = context?.items.length ?? 0
  const pendingAllocationCount = allocationCount - approvedAllocationCount

  useEffect(() => {
    onCompleteChange(verificationComplete, approvedAllocationCount, allocationCount)
  }, [allocationCount, approvedAllocationCount, onCompleteChange, verificationComplete])

  const obtainLocation = async (itemId: string) => {
    setError('')
    try {
      setDeviceLocations((current) => ({ ...current, [itemId]: undefined }))
      const location = await currentPosition()
      if (!Number.isFinite(location.lat) || location.lat < -90 || location.lat > 90
        || !Number.isFinite(location.lng) || location.lng < -180 || location.lng > 180) {
        throw new Error('The device returned invalid GPS coordinates.')
      }
      setDeviceLocations((current) => ({ ...current, [itemId]: location }))
    } catch (locationError) {
      setError(locationError instanceof Error ? locationError.message : 'Unable to read device location.')
    }
  }

  const assessImage = async (itemId: string, declaredVegetable: string) => {
    const file = files[itemId]
    if (!file) {
      setError('Capture or select an inspection image before assessment.')
      return
    }
    setWorkingItem(itemId)
    setError('')
    setNotice('')
    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('declared_vegetable', declaredVegetable)
      const response = await fetch('/api/logistics/verification-assessment', { method: 'POST', body: formData })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(responseError(payload, 'Unable to assess this inspection image.'))
      const parsed = qualityAssessmentResponseSchema.safeParse(payload)
      if (!parsed.success) throw new Error('The quality service returned an invalid assessment.')
      setAssessments((current) => ({ ...current, [itemId]: parsed.data }))
      setNotice(`Hybrid visual review status: ${parsed.data.assessment_status.replaceAll('_', ' ')}. Physical inspection remains required.`)
    } catch (assessmentError) {
      setError(assessmentError instanceof Error ? assessmentError.message : 'Unable to assess this inspection image.')
    } finally {
      setWorkingItem('')
    }
  }

  const submitVerification = async (item: VerificationItem, decision: 'approved' | 'rejected') => {
    const file = files[item.order_item_id]
    const location = deviceLocations[item.order_item_id]
    const measured = Number(measuredQuantities[item.order_item_id])
    if (!file) return setError('Capture or select a fresh image for this product allocation.')
    if (!location) return setError('Record the device GPS coordinates before submitting verification.')
    if (!Number.isFinite(measured) || measured < 0) return setError('Enter a valid measured quantity.')
    if (!qualityNotes[item.order_item_id]?.trim() || !remarks[item.order_item_id]?.trim()) {
      return setError('Manual quality inspection notes and remarks are required.')
    }
    if (!observedNames[item.order_item_id]?.trim()) return setError('Record the observed produce identity.')
    const selectedLocation = locationChoices[item.order_item_id]
      || (context ? defaultPointId(context.verification_points, route) : 'farmer_pickup')
    const selectedPoint = context?.verification_points.find((point) => point.id === selectedLocation)
    const assessment = assessments[item.order_item_id]
    if (decision === 'approved'
      && (!identityMatches[item.order_item_id] || measured !== item.declared_quantity)) {
      return setError('Identity and quantity discrepancies must be rejected for hold or replacement resolution.')
    }

    setWorkingItem(item.order_item_id)
    setError('')
    setNotice('')
    try {
      const body = new FormData()
      body.set('file', file)
      body.set('order_id', orderId)
      body.set('order_item_id', item.order_item_id)
      body.set('decision', decision)
      body.set('observed_product_name', observedNames[item.order_item_id].trim())
      body.set('identity_matches', String(Boolean(identityMatches[item.order_item_id])))
      body.set('measured_quantity', String(measured))
      body.set('manual_quality_notes', qualityNotes[item.order_item_id].trim())
      body.set('remarks', remarks[item.order_item_id].trim())
      body.set('location_type', selectedLocation === 'farmer_pickup' ? 'farmer_pickup' : 'registered_point')
      if (selectedLocation !== 'farmer_pickup' && selectedPoint) body.set('verification_point_id', selectedPoint.id)
      body.set('device_lat', String(location.lat))
      body.set('device_lng', String(location.lng))
      if (assessment?.assessment_proof) body.set('assessment_proof', assessment.assessment_proof)

      const response = await fetch('/api/logistics/verifications', { method: 'POST', body })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(responseError(payload, 'Unable to save the physical verification.'))
      setNotice(`Allocation ${decision === 'approved' ? 'approved' : 'rejected and placed on hold'}.`)
      await refresh()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to save the physical verification.')
    } finally {
      setWorkingItem('')
    }
  }

  const recordResolution = async (item: VerificationItem, resolution: 'replacement_requested' | 'resolved') => {
    const notes = resolutionNotes[item.order_item_id]?.trim()
    if (!notes) return setError('Add resolution remarks before saving the event.')
    setWorkingItem(item.order_item_id)
    setError('')
    try {
      const response = await fetch('/api/logistics/verification-resolution', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: orderId,
          order_item_id: item.order_item_id,
          resolution,
          notes,
        }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(responseError(payload, 'Unable to save the resolution event.'))
      setNotice(`Resolution recorded: ${resolution.replaceAll('_', ' ')}.`)
      await refresh()
    } catch (resolutionError) {
      setError(resolutionError instanceof Error ? resolutionError.message : 'Unable to save the resolution event.')
    } finally {
      setWorkingItem('')
    }
  }

  if (loading) return <div className="h-32 animate-pulse rounded-lg bg-surface-elevated" />
  if (!context) return <Alert type="error">{error || 'Verification information is unavailable.'}</Alert>

  return (
    <Card className="border border-border bg-card-bg">
      <CardHeader className="border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base text-foreground">4. Physical consignment verification · {context.order_reference}</CardTitle>
          <Badge variant={verificationComplete ? 'success' : 'warning'}>
            {approvedAllocationCount}/{allocationCount} allocations approved
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Verify every product allocation before final dispatch. YOLO is visual quality evidence only; it does not measure weight, establish food safety, or certify an entire consignment.
        </p>
        {route?.verification_point && (
          <p className="text-sm font-medium text-foreground">
            Route-selected point: {route.verification_point.name} · estimated insertion detour {route.verification_point.additional_distance_km} km / {route.verification_point.additional_duration_minutes} min.
            {' '}{route.verification_point.selection_methodology}
          </p>
        )}
      </CardHeader>
      <CardContent className="space-y-4 p-4">
        {error && <Alert type="error" onClose={() => setError('')}>{error}</Alert>}
        {notice && <Alert type="success" onClose={() => setNotice('')}>{notice}</Alert>}
        {verificationComplete
          ? <Alert type="success">All order product allocations have an approved physical verification.</Alert>
          : <Alert type="warning">
            Physical verification pending: {pendingAllocationCount} allocation{pendingAllocationCount === 1 ? '' : 's'} still require approval. Final dispatch remains blocked.
          </Alert>}

        {context.items.map((item) => {
          const needsYolo = supportedProduce.test(item.product_name)
          const selectedLocation = locationChoices[item.order_item_id]
            || defaultPointId(context.verification_points, route)
          const selectedPoint = context.verification_points.find((point) => point.id === selectedLocation)
          const latest = item.latest_verification
          const gps = deviceLocations[item.order_item_id]
          const assessment = assessments[item.order_item_id]
          return (
            <section key={item.order_item_id} className="space-y-4 rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 gap-3">
                  {item.product_image_url && (
                    // This is the existing marketplace listing image, shown as reference evidence.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.product_image_url} alt="" className="h-16 w-16 rounded-md object-cover" />
                  )}
                  <div>
                    <h3 className="font-semibold text-foreground">
                      {item.product_name}{item.variety ? ` · ${item.variety}` : ''}
                    </h3>
                    <p className="text-sm text-muted-foreground">
                      Order {context.order_reference} · {item.farmer_name} · Declared {item.declared_quantity} {item.unit}
                    </p>
                    {item.quality_grade && <p className="text-xs text-muted-foreground">Listing grade: {item.quality_grade}</p>}
                  </div>
                </div>
                {latest && (
                  <Badge variant={latest.decision === 'approved' ? 'success' : 'danger'}>
                    {latest.decision} · {new Date(latest.verified_at).toLocaleString()}
                  </Badge>
                )}
              </div>

              <div className="rounded-md bg-surface-elevated/50 p-3 text-sm">
                <p className="font-semibold text-foreground">Original quality evidence</p>
                {item.original_quality_assessment.state === 'unavailable' ? (
                  <p className="mt-1 text-muted-foreground">Historical quality evidence unavailable.</p>
                ) : item.original_quality_assessment.state === 'none' ? (
                  <p className="mt-1 text-muted-foreground">No original listing quality assessment was recorded.</p>
                ) : (
                  <div className="mt-1 space-y-1 text-muted-foreground">
                    {item.original_quality_assessment.modelVersion && (
                      <p>YOLO model: {item.original_quality_assessment.modelVersion}</p>
                    )}
                    {item.original_quality_assessment.freshCount !== undefined
                      && item.original_quality_assessment.defectiveCount !== undefined && (
                      <p>
                        {item.original_quality_assessment.freshCount} visually fresh / {item.original_quality_assessment.defectiveCount} visually defective detections
                      </p>
                    )}
                    {item.original_quality_assessment.freshnessPercentage !== undefined && (
                      <p>Visible freshness: {item.original_quality_assessment.freshnessPercentage}%</p>
                    )}
                    {item.original_quality_assessment.imageSha256 && (
                      <p>Image SHA-256: {item.original_quality_assessment.imageSha256.slice(0, 16)}…</p>
                    )}
                    {item.original_quality_assessment.state === 'partial'
                      && !item.original_quality_assessment.modelVersion
                      && item.original_quality_assessment.freshCount === undefined
                      && item.original_quality_assessment.defectiveCount === undefined
                      && item.original_quality_assessment.freshnessPercentage === undefined
                      && !item.original_quality_assessment.imageSha256 && (
                      <p>Original quality assessment is incomplete; no valid evidence fields are available.</p>
                    )}
                  </div>
                )}
              </div>

              {latest && latest.decision === 'rejected' && (
                <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
                  <p className="font-semibold text-foreground">
                    Resolution state: {item.latest_resolution?.resolution.replaceAll('_', ' ') || 'on hold'}
                  </p>
                  {item.latest_resolution && <p className="text-xs text-muted-foreground">{item.latest_resolution.notes}</p>}
                  <Input
                    label="Resolution remarks"
                    value={resolutionNotes[item.order_item_id] || ''}
                    onChange={(event) => setResolutionNotes((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" isLoading={workingItem === item.order_item_id}
                      onClick={() => void recordResolution(item, 'replacement_requested')}>
                      Request replacement
                    </Button>
                    <Button size="sm" variant="outline" isLoading={workingItem === item.order_item_id}
                      onClick={() => void recordResolution(item, 'resolved')}>
                      Record resolution
                    </Button>
                  </div>
                </div>
              )}

              {latest?.decision !== 'approved' && (
                <div className="grid gap-3 lg:grid-cols-2">
                  <label className="block text-xs font-semibold text-foreground">
                    Fresh inspection image (camera or upload)
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      capture="environment"
                      className="mt-1.5 block w-full text-sm text-muted-foreground"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        setFiles((current) => ({ ...current, [item.order_item_id]: file }))
                        setAssessments((current) => ({ ...current, [item.order_item_id]: undefined }))
                      }}
                    />
                  </label>
                  <div className="flex items-end gap-2">
                    <Button variant="outline" size="sm" onClick={() => void obtainLocation(item.order_item_id)}>
                      Record device GPS
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {gps ? `${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)}` : 'GPS permission required'}
                    </span>
                  </div>

                  {needsYolo ? (
                    <div className="space-y-2 lg:col-span-2">
                      <p className="text-sm text-muted-foreground">
                        YOLO detections and Gemini observations are advisory. If automated assessment is unavailable or inconclusive, continue with the required manual physical inspection.
                      </p>
                      <Button variant="outline" size="sm" isLoading={workingItem === item.order_item_id}
                        disabled={!files[item.order_item_id]}
                        onClick={() => void assessImage(item.order_item_id, item.product_name)}>
                        Run hybrid visual assessment
                      </Button>
                      {assessment && (
                        <div className="space-y-2">
                          <QualityAssessmentStatus result={assessment} />
                          <div className="rounded-md border border-border p-2 text-xs">
                            <p className="font-semibold text-foreground">Raw YOLO detections · unchanged</p>
                            {assessment.detections.length === 0 ? (
                              <p className="mt-1 text-muted-foreground">No detections.</p>
                            ) : (
                              <ul className="mt-1 space-y-1">
                                {assessment.detections.map((detection, index) => (
                                  <li key={`${detection.class_id}-${index}`} className="flex justify-between gap-2">
                                    <span>{detection.vegetable} · {detection.condition}</span>
                                    <span className="font-mono text-muted-foreground">{(detection.confidence * 100).toFixed(1)}%</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <Alert type="info">This produce is not supported by the model. Manual physical inspection is required; no YOLO result will be used.</Alert>
                  )}

                  <Input
                    label="Observed product identity"
                    value={observedNames[item.order_item_id] ?? item.product_name}
                    onChange={(event) => setObservedNames((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                  />
                  <Input
                    label={`Measured quantity (${item.unit})`}
                    type="number"
                    min="0"
                    step="0.001"
                    value={measuredQuantities[item.order_item_id] ?? ''}
                    onChange={(event) => setMeasuredQuantities((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                  />
                  <label className="flex items-center gap-2 text-sm text-foreground">
                    <input type="checkbox" checked={Boolean(identityMatches[item.order_item_id])}
                      onChange={(event) => setIdentityMatches((current) => ({ ...current, [item.order_item_id]: event.target.checked }))} />
                    Physical product identity matches the order listing
                  </label>
                  <label className="block text-xs font-semibold text-foreground">
                    Verification location
                    <select
                      value={selectedLocation}
                      onChange={(event) => setLocationChoices((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                      className="mt-1.5 w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-sm font-normal"
                    >
                      <option value="farmer_pickup">Authorized verification at {item.farmer_name}&apos;s pickup location (fallback)</option>
                      {context.verification_points.map((point) => (
                        <option key={point.id} value={point.id}>{point.name} · {point.address}</option>
                      ))}
                    </select>
                    {selectedPoint && <span className="mt-1 block font-normal text-muted-foreground">{selectedPoint.lat}, {selectedPoint.lng}</span>}
                  </label>
                  <label className="block text-xs font-semibold text-foreground lg:col-span-2">
                    Manual physical quality inspection notes
                    <textarea
                      required
                      rows={3}
                      value={qualityNotes[item.order_item_id] || ''}
                      onChange={(event) => setQualityNotes((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                      className="mt-1.5 w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-sm font-normal text-foreground"
                      placeholder="Describe visible condition, packaging, spoilage, and the complete physical check performed."
                    />
                  </label>
                  <label className="block text-xs font-semibold text-foreground lg:col-span-2">
                    Inspection remarks
                    <textarea
                      required
                      rows={2}
                      value={remarks[item.order_item_id] || ''}
                      onChange={(event) => setRemarks((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                      className="mt-1.5 w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-sm font-normal text-foreground"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2 lg:col-span-2">
                    <Button size="sm" variant="primary" isLoading={workingItem === item.order_item_id}
                      onClick={() => void submitVerification(item, 'approved')}>
                      Approve allocation
                    </Button>
                    <Button size="sm" variant="outline" isLoading={workingItem === item.order_item_id}
                      onClick={() => void submitVerification(item, 'rejected')}>
                      Reject and place on hold
                    </Button>
                  </div>
                </div>
              )}

              {latest && (
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>
                    Verifier {latest.verifier_user_id} · evidence SHA-256 {latest.evidence_sha256} · observed {latest.observed_product_name}: {latest.measured_quantity} {latest.quantity_unit}. Server timestamp is immutable.
                  </p>
                  <a
                    className="inline-block font-semibold text-primary underline"
                    href={`/api/logistics/verification-evidence?order_id=${encodeURIComponent(orderId)}&verification_id=${encodeURIComponent(latest.id)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open private inspection evidence (5-minute link)
                  </a>
                </div>
              )}
            </section>
          )
        })}
      </CardContent>
    </Card>
  )
}
