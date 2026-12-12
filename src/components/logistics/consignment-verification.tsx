'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, Input } from '@/components/ui'
import { useLanguage } from '@/contexts/LanguageContext'
import { routeInsertionStops, selectVerificationPoint, type OrderRouteEstimate } from '@/lib/logistics/route'
import {
  parseHistoricalQualityAssessment,
  type HistoricalQualityAssessment,
} from '@/lib/logistics/verification-evidence'
import { QualityAssessmentStatus } from '@/components/quality/quality-assessment'
import { evaluateApprovedProductIdentity } from '@/lib/logistics/verification-identity'
import {
  qualityAssessmentResponseSchema,
  type QualityAssessmentResponse,
} from '@/types/quality'
import {
  IMAGE_UPLOAD_LIMIT_LABEL,
  IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
  isImageUploadTooLarge,
} from '@/lib/http/upload-limits'

interface VerificationPoint {
  id: string
  name: string
  address: string
  lat: number
  lng: number
}

interface SupplierVerificationPointAssignment {
  farmer_id: string
  verification_point_id: string
  name: string
  address: string
  lat: number
  lng: number
  is_active: boolean
  assigned_at: string | null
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
  product_name_snapshot_source: string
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
  supplier_assignments: SupplierVerificationPointAssignment[]
}

interface ConsignmentVerificationProps {
  orderId: string
  buyerName: string
  route: OrderRouteEstimate | null
  onCompleteChange: (complete: boolean, approvedAllocations: number, allocationCount: number) => void
  onAssignmentChange: () => void
}

type DeviceLocation = { lat: number; lng: number }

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
    product_name_snapshot_source: typeof value.product_name_snapshot_source === 'string'
      ? value.product_name_snapshot_source
      : 'missing',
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

function parseSupplierAssignment(value: unknown): SupplierVerificationPointAssignment | null {
  if (!isRecord(value)
    || typeof value.farmer_id !== 'string'
    || typeof value.verification_point_id !== 'string'
    || typeof value.name !== 'string'
    || typeof value.address !== 'string'
    || !finiteNumber(value.lat) || value.lat < -90 || value.lat > 90
    || !finiteNumber(value.lng) || value.lng < -180 || value.lng > 180
    || typeof value.is_active !== 'boolean') return null
  return {
    farmer_id: value.farmer_id,
    verification_point_id: value.verification_point_id,
    name: value.name,
    address: value.address,
    lat: value.lat,
    lng: value.lng,
    is_active: value.is_active,
    assigned_at: typeof value.assigned_at === 'string' ? value.assigned_at : null,
  }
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
  buyerName,
  route,
  onCompleteChange,
  onAssignmentChange,
}: ConsignmentVerificationProps) {
  const { t } = useLanguage()
  const [context, setContext] = useState<VerificationContext | null>(null)
  const [loading, setLoading] = useState(true)
  const [workingItem, setWorkingItem] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [files, setFiles] = useState<Record<string, File | undefined>>({})
  const [assessments, setAssessments] = useState<Record<string, QualityAssessmentResponse | undefined>>({})
  const imagePreviews = useMemo(() => Object.fromEntries(
    Object.entries(files)
      .filter((entry): entry is [string, File] => entry[1] instanceof File)
      .map(([itemId, file]) => [itemId, URL.createObjectURL(file)]),
  ), [files])
  const [observedNames, setObservedNames] = useState<Record<string, string>>({})
  const [measuredQuantities, setMeasuredQuantities] = useState<Record<string, string>>({})
  const [qualityNotes, setQualityNotes] = useState<Record<string, string>>({})
  const [remarks, setRemarks] = useState<Record<string, string>>({})
  const [manualIdentityConfirmations, setManualIdentityConfirmations] = useState<Record<string, boolean>>({})
  const [locationChoices, setLocationChoices] = useState<Record<string, string>>({})
  const [deviceLocations, setDeviceLocations] = useState<Record<string, DeviceLocation | undefined>>({})
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({})
  const [supplierAssignmentChoices, setSupplierAssignmentChoices] = useState<Record<string, string>>({})
  const [bulkAssignmentPointId, setBulkAssignmentPointId] = useState('')
  const [assignmentWorking, setAssignmentWorking] = useState(false)
  const [assessmentClock, setAssessmentClock] = useState(() => Date.now())

  useEffect(() => () => {
    Object.values(imagePreviews).forEach((url) => URL.revokeObjectURL(url))
  }, [imagePreviews])

  useEffect(() => {
    const futureExpiries = Object.values(assessments)
      .map((assessment) => assessment?.assessment_expires_at
        ? Date.parse(assessment.assessment_expires_at)
        : Number.NaN)
      .filter((expiry) => Number.isFinite(expiry) && expiry > assessmentClock)
    if (futureExpiries.length === 0) return
    const nextExpiry = Math.min(...futureExpiries)
    const timer = window.setTimeout(
      () => setAssessmentClock(Date.now()),
      Math.max(0, nextExpiry - assessmentClock + 1),
    )
    return () => window.clearTimeout(timer)
  }, [assessmentClock, assessments])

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
        || !Array.isArray(payload.items) || !Array.isArray(payload.verification_points)
        || !Array.isArray(payload.supplier_assignments)) {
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
        supplier_assignments: payload.supplier_assignments
          .map(parseSupplierAssignment)
          .filter((assignment): assignment is SupplierVerificationPointAssignment => assignment !== null),
      }
      setContext(loaded)
      setSupplierAssignmentChoices(Object.fromEntries(loaded.supplier_assignments.map((assignment) => [
        assignment.farmer_id,
        assignment.verification_point_id,
      ])))
      setMeasuredQuantities((current) => Object.fromEntries(loaded.items.map((item) => [
        item.order_item_id,
        current[item.order_item_id] ?? String(item.declared_quantity),
      ])))
      setObservedNames((current) => Object.fromEntries(loaded.items.map((item) => [
        item.order_item_id,
        current[item.order_item_id] ?? '',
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
  const supplierAllocations = useMemo(() => {
    const groups = new Map<string, VerificationItem[]>()
    for (const item of context?.items ?? []) {
      const current = groups.get(item.farmer_id) || []
      current.push(item)
      groups.set(item.farmer_id, current)
    }
    return Array.from(groups.entries()).map(([farmerId, items]) => ({ farmerId, items }))
  }, [context])
  const assignmentByFarmer = useMemo(
    () => new Map((context?.supplier_assignments ?? []).map((assignment) => [assignment.farmer_id, assignment])),
    [context],
  )

  const saveAssignments = async (assignments: Array<{ farmer_id: string; verification_point_id: string }>) => {
    setAssignmentWorking(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/logistics/verification-assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: orderId, assignments }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(responseError(payload, 'Unable to save verification point assignment.'))
      setNotice(t('verification.point_assignment_saved'))
      await refresh()
      onAssignmentChange()
    } catch (assignmentError) {
      setError(assignmentError instanceof Error
        ? assignmentError.message
        : 'Unable to save verification point assignment.')
    } finally {
      setAssignmentWorking(false)
    }
  }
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

  const assessImage = async (item: VerificationItem) => {
    const itemId = item.order_item_id
    const file = files[itemId]
    if (!file) {
      setError('Capture or select an inspection image before assessment.')
      return
    }
    if (isImageUploadTooLarge(file.size)) {
      setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
      return
    }
    setWorkingItem(itemId)
    setError('')
    setNotice('')
    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('order_id', orderId)
      formData.append('order_item_id', itemId)
      const response = await fetch('/api/logistics/verification-assessment', { method: 'POST', body: formData })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(responseError(payload, 'Unable to assess this inspection image.'))
      const parsed = qualityAssessmentResponseSchema.safeParse(payload)
      if (!parsed.success) throw new Error('The quality service returned an invalid assessment.')
      setAssessments((current) => ({ ...current, [itemId]: parsed.data }))
      setManualIdentityConfirmations((current) => ({ ...current, [itemId]: false }))
      setNotice(`Identity result: ${parsed.data.identity_outcome.replaceAll('_', ' ')} · source: ${parsed.data.assessment_source.replaceAll('_', ' ')}. Physical inspection remains required.`)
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
    if (isImageUploadTooLarge(file.size)) return setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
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
    const assessmentExpiry = assessment?.assessment_expires_at
      ? Date.parse(assessment.assessment_expires_at)
      : Number.NaN
    const assessmentIsCurrent = Boolean(
      assessment?.assessment_proof
      && Number.isFinite(assessmentExpiry)
      && assessmentExpiry > assessmentClock,
    )
    if (decision === 'approved') {
      const identityDecision = evaluateApprovedProductIdentity({
        expectedCommodity: item.product_name,
        observedCommodity: observedNames[item.order_item_id]?.trim() || '',
        outcome: assessment?.identity_outcome ?? null,
        assessmentVerified: assessmentIsCurrent,
        manualConfirmation: Boolean(manualIdentityConfirmations[item.order_item_id]),
        requiresManualReview: item.product_name_snapshot_source !== 'order_time',
      })
      if (!identityDecision.allowed) return setError(identityDecision.reason)
      if (measured !== item.declared_quantity) {
        return setError('Measured quantity differs from the ordered quantity. Reject the allocation for resolution.')
      }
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
      body.set('manual_identity_confirmation', String(Boolean(manualIdentityConfirmations[item.order_item_id])))
      body.set('measured_quantity', String(measured))
      body.set('manual_quality_notes', qualityNotes[item.order_item_id].trim())
      body.set('remarks', remarks[item.order_item_id].trim())
      body.set('location_type', selectedLocation === 'farmer_pickup' ? 'farmer_pickup' : 'registered_point')
      if (selectedLocation !== 'farmer_pickup' && selectedPoint) body.set('verification_point_id', selectedPoint.id)
      body.set('device_lat', String(location.lat))
      body.set('device_lng', String(location.lng))
      if (assessment?.assessment_proof
        && (decision === 'approved' || assessmentIsCurrent)) {
        body.set('assessment_proof', assessment.assessment_proof)
      }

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

        <section className="space-y-3 rounded-lg border border-border p-4">
          <div>
            <h3 className="font-semibold text-foreground">{t('verification.assignment_title')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {context.order_reference} · {t('verification.buyer')}: {buyerName}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2 rounded-md bg-surface-elevated p-3">
            <label className="min-w-56 flex-1 text-xs font-semibold text-foreground">
              {t('verification.assign_all_label')}
              <select
                value={bulkAssignmentPointId}
                onChange={(event) => setBulkAssignmentPointId(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-sm font-normal"
              >
                <option value="">{t('verification.select_point')}</option>
                {context.verification_points.map((point) => (
                  <option key={point.id} value={point.id}>{point.name} · {point.address}</option>
                ))}
              </select>
            </label>
            <Button
              size="sm"
              variant="outline"
              isLoading={assignmentWorking}
              disabled={!bulkAssignmentPointId || assignmentWorking || supplierAllocations.every(({ items }) =>
                items.some((item) => item.latest_verification !== null),
              )}
              onClick={() => void saveAssignments(supplierAllocations
                .filter(({ items }) => items.every((item) => item.latest_verification === null))
                .map(({ farmerId }) => ({
                  farmer_id: farmerId,
                  verification_point_id: bulkAssignmentPointId,
                })))}
            >
              {t('verification.assign_all')}
            </Button>
          </div>
          {context.verification_points.length === 0 && (
            <p role="status" className="text-sm text-muted-foreground">{t('verification.no_authorized_points')}</p>
          )}
          {supplierAllocations.map(({ farmerId, items }) => {
            const currentAssignment = assignmentByFarmer.get(farmerId)
            const selectedPointId = supplierAssignmentChoices[farmerId]
              ?? currentAssignment?.verification_point_id
              ?? ''
            const canAssign = items.every((item) => item.latest_verification === null)
              && context.status === 'ready_for_pickup'
            const produceSummary = items
              .map((item) => `${item.product_name}: ${item.declared_quantity} ${item.unit}`)
              .join(' · ')
            return (
              <div key={farmerId} className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
                <div className="text-sm">
                  <p className="font-semibold text-foreground">{items[0].farmer_name}</p>
                  <p className="text-xs text-muted-foreground">{produceSummary}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('verification.current_point')}: {currentAssignment?.name || t('verification.not_assigned')}
                  </p>
                  {currentAssignment && (
                    <p className="text-xs text-muted-foreground">
                      {currentAssignment.address} · {currentAssignment.lat}, {currentAssignment.lng}
                    </p>
                  )}
                  {!canAssign && (
                    <p className="mt-1 text-xs text-muted-foreground">{t('verification.assignment_locked')}</p>
                  )}
                </div>
                <div className="flex items-end gap-2">
                  <label className="min-w-0 flex-1 text-xs font-semibold text-foreground">
                    {t('verification.select_point')}
                    <select
                      value={selectedPointId}
                      disabled={!canAssign || assignmentWorking}
                      onChange={(event) => setSupplierAssignmentChoices((current) => ({
                        ...current,
                        [farmerId]: event.target.value,
                      }))}
                      className="mt-1.5 w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-sm font-normal"
                    >
                      <option value="">{t('verification.select_point')}</option>
                      {context.verification_points.map((point) => (
                        <option key={point.id} value={point.id}>{point.name} · {point.address}</option>
                      ))}
                    </select>
                  </label>
                  <Button
                    size="sm"
                    variant="primary"
                    isLoading={assignmentWorking}
                    disabled={!canAssign || !selectedPointId || assignmentWorking}
                    onClick={() => void saveAssignments([{
                      farmer_id: farmerId,
                      verification_point_id: selectedPointId,
                    }])}
                  >
                    {currentAssignment ? t('verification.reassign_point') : t('verification.assign_point')}
                  </Button>
                </div>
              </div>
            )
          })}
        </section>

        {context.items.map((item) => {
          const assignedPoint = assignmentByFarmer.get(item.farmer_id)
          const selectedLocation = locationChoices[item.order_item_id]
            || assignedPoint?.verification_point_id
            || defaultPointId(context.verification_points, route)
          const selectedPoint = context.verification_points.find((point) => point.id === selectedLocation)
          const latest = item.latest_verification
          const gps = deviceLocations[item.order_item_id]
          const assessment = assessments[item.order_item_id]
          const assessmentExpiry = assessment?.assessment_expires_at
            ? Date.parse(assessment.assessment_expires_at)
            : Number.NaN
          const assessmentIsCurrent = Boolean(
            assessment?.assessment_proof
            && Number.isFinite(assessmentExpiry)
            && assessmentExpiry > assessmentClock,
          )
          const manualIdentityConfirmation = Boolean(manualIdentityConfirmations[item.order_item_id])
          const identityDecision = evaluateApprovedProductIdentity({
            expectedCommodity: item.product_name,
            observedCommodity: observedNames[item.order_item_id] || '',
            outcome: assessment?.identity_outcome ?? null,
            assessmentVerified: assessmentIsCurrent,
            manualConfirmation: manualIdentityConfirmation,
            requiresManualReview: item.product_name_snapshot_source !== 'order_time',
          })
          const approvalBlockers = [
            ...(!files[item.order_item_id] ? ['Capture a fresh inspection image.'] : []),
            ...(!gps ? ['Record device GPS; the server will validate proximity to the verification site.'] : []),
            ...(!identityDecision.allowed ? [identityDecision.reason] : []),
            ...(assessment?.assessment_proof && !assessmentIsCurrent
              ? ['The identity assessment expired; run it again for this image and allocation.']
              : []),
            ...(item.product_name_snapshot_source === 'missing'
              ? ['The order has no saved expected-product snapshot; approval is unavailable.']
              : []),
            ...(Number(measuredQuantities[item.order_item_id]) !== item.declared_quantity
              ? ['The measured quantity must equal the ordered quantity.']
              : []),
            ...(!qualityNotes[item.order_item_id]?.trim() ? ['Complete the manual quality inspection notes.'] : []),
            ...(!remarks[item.order_item_id]?.trim() ? ['Add inspection remarks.'] : []),
            ...(latest?.decision === 'rejected' && item.latest_resolution?.resolution !== 'resolved'
              ? ['Record a resolution before re-verifying this rejected allocation.']
              : []),
          ]
          return (
            <section key={item.order_item_id} className="space-y-4 rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 gap-3">
                  {item.product_image_url && (
                    // This is the existing marketplace listing image, shown as reference evidence.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.product_image_url} alt="Original product listing image" className="h-16 w-16 rounded-md object-cover" />
                  )}
                  <div>
                    <h3 className="font-semibold text-foreground">
                      {item.product_name}{item.variety ? ` · ${item.variety}` : ''}
                    </h3>
                    <p className="text-sm text-muted-foreground">
                      Order {context.order_reference} · Allocation {item.order_item_id.slice(0, 8)} · {item.farmer_name}
                    </p>
                    <p className="text-sm font-medium text-foreground">
                      Expected commodity: {item.product_name}{item.variety ? ` · ${item.variety}` : ''} · Ordered quantity: {item.declared_quantity} {item.unit}
                    </p>
                    <p className={item.product_name_snapshot_source === 'order_time'
                      ? 'text-xs text-emerald-700 dark:text-emerald-400'
                      : 'text-xs font-medium text-amber-700 dark:text-amber-400'}>
                      {item.product_name_snapshot_source === 'order_time'
                        ? 'Expected product is from the order-time snapshot.'
                        : item.product_name_snapshot_source === 'legacy_catalog_backfill'
                          ? 'Expected product was backfilled from the current product catalog; administrator manual confirmation is required.'
                          : 'Expected product snapshot is unavailable; approval is blocked.'}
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
                    New physical inspection image (camera or upload; up to {IMAGE_UPLOAD_LIMIT_LABEL})
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      capture="environment"
                      className="mt-1.5 block w-full text-sm text-muted-foreground"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        if (file && isImageUploadTooLarge(file.size)) {
                          setFiles((current) => ({ ...current, [item.order_item_id]: undefined }))
                          setAssessments((current) => ({ ...current, [item.order_item_id]: undefined }))
                          setManualIdentityConfirmations((current) => ({ ...current, [item.order_item_id]: false }))
                          setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
                          event.currentTarget.value = ''
                          return
                        }
                        setError('')
                        setFiles((current) => ({ ...current, [item.order_item_id]: file }))
                        setAssessments((current) => ({ ...current, [item.order_item_id]: undefined }))
                        setManualIdentityConfirmations((current) => ({ ...current, [item.order_item_id]: false }))
                      }}
                    />
                  </label>
                  <div className="space-y-2 rounded-md border border-border p-3 text-sm">
                    <p className="font-semibold text-foreground">Administrator and GPS checks</p>
                    <p className="text-muted-foreground">
                      Administrator authorization is verified by the server before saving. GPS coordinates are checked against the selected site&apos;s configured radius.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => void obtainLocation(item.order_item_id)}>
                        Record device GPS
                      </Button>
                      <span className={gps ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                        {gps ? `Captured: ${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)} · server proximity check pending` : 'GPS not recorded'}
                      </span>
                    </div>
                  </div>

                  {imagePreviews[item.order_item_id] && (
                    <div className="space-y-2 rounded-md border border-border p-3">
                      <p className="text-sm font-semibold text-foreground">Captured physical evidence</p>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={imagePreviews[item.order_item_id]}
                        alt={`New physical inspection evidence for ${item.product_name}`}
                        className="max-h-64 w-full rounded-md bg-surface-elevated object-contain"
                      />
                    </div>
                  )}

                  <div className="space-y-2 lg:col-span-2">
                    <p className="text-sm text-muted-foreground">
                      YOLO detections and Gemini-assisted observations are advisory. The assessment uses the ordered allocation&apos;s product name, not a client-supplied commodity. A reliable mismatch cannot be approved.
                    </p>
                    <Button variant="outline" size="sm" isLoading={workingItem === item.order_item_id}
                      disabled={!files[item.order_item_id] || workingItem !== ''}
                      onClick={() => void assessImage(item)}>
                      Run identity and visual assessment
                    </Button>
                    {assessment && (
                      <div className="space-y-2">
                        <div className="rounded-md border border-border bg-surface-elevated/50 p-3 text-sm">
                          <p className="font-semibold text-foreground">
                            Product identity: <span className="capitalize">{assessment.identity_outcome.replaceAll('_', ' ')}</span>
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            Assessment source: {assessment.assessment_source.replaceAll('_', ' ')} · Quality review: {assessment.assessment_status.replaceAll('_', ' ')}
                          </p>
                          <p className={assessmentIsCurrent ? 'text-emerald-700 dark:text-emerald-400' : 'font-medium text-red-700 dark:text-red-400'}>
                            {assessmentIsCurrent && assessment.assessment_expires_at
                              ? `Allocation-and-image-bound assessment valid until ${new Date(assessment.assessment_expires_at).toLocaleTimeString()}.`
                              : 'Assessment expired or freshness could not be verified; rerun before approval.'}
                          </p>
                          <p className="text-muted-foreground">
                            Maximum YOLO confidence: {assessment.detections.length
                              ? `${(Math.max(...assessment.detections.map((detection) => detection.confidence)) * 100).toFixed(1)}%`
                              : 'Unavailable'}
                          </p>
                          <p className="text-muted-foreground">
                            Gemini-assisted identity: {assessment.gemini_visual_identification || 'Unavailable'}
                            {assessment.validation_error ? ` · ${assessment.validation_error.replaceAll('_', ' ')}` : ''}
                          </p>
                          {assessment.visible_damage.length > 0 && (
                            <p className="text-muted-foreground">
                              Visual quality observations: {assessment.visible_damage.join('; ')}
                            </p>
                          )}
                          {assessment.image_suitable !== null && (
                            <p className="text-muted-foreground">
                              Image suitability: {assessment.image_suitable ? 'suitable for visual review' : 'unsuitable; manual inspection required'}
                            </p>
                          )}
                        </div>
                        <QualityAssessmentStatus result={assessment} />
                        <div className="rounded-md border border-border p-3 text-xs">
                          <p className="font-semibold text-foreground">Raw YOLO detections · unchanged and separate from Gemini</p>
                          {assessment.detections.length === 0 ? (
                            <p className="mt-1 text-muted-foreground">No YOLO detections.</p>
                          ) : (
                            <ul className="mt-1 space-y-1">
                              {assessment.detections.map((detection, index) => (
                                <li key={`${detection.class_id}-${index}`} className="flex justify-between gap-2">
                                  <span>{detection.class_name} · {detection.vegetable} · {detection.condition}</span>
                                  <span className="font-mono text-muted-foreground">{(detection.confidence * 100).toFixed(1)}%</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        {(assessment.identity_outcome !== 'matched'
                          || item.product_name_snapshot_source !== 'order_time') && (
                          <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-foreground">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={manualIdentityConfirmation}
                              onChange={(event) => setManualIdentityConfirmations((current) => ({
                                ...current,
                                [item.order_item_id]: event.target.checked,
                              }))}
                            />
                            <span>
                              I physically inspected this allocation and confirm the observed commodity matches the expected product. This administrator review decision will be included in the verification audit record.
                            </span>
                          </label>
                        )}
                      </div>
                    )}
                  </div>

                  <Input
                    label="Physically observed commodity"
                    value={observedNames[item.order_item_id] ?? ''}
                    onChange={(event) => {
                      setObservedNames((current) => ({ ...current, [item.order_item_id]: event.target.value }))
                      setManualIdentityConfirmations((current) => ({ ...current, [item.order_item_id]: false }))
                    }}
                    placeholder={`Enter observed product (expected: ${item.product_name})`}
                  />
                  <Input
                    label={`Measured quantity (${item.unit})`}
                    type="number"
                    min="0"
                    step="0.001"
                    value={measuredQuantities[item.order_item_id] ?? ''}
                    onChange={(event) => setMeasuredQuantities((current) => ({ ...current, [item.order_item_id]: event.target.value }))}
                  />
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
                    <span className="mt-1 block font-normal text-muted-foreground">
                      {selectedPoint
                        ? `${selectedPoint.name} · ${selectedPoint.address} · ${selectedPoint.lat}, ${selectedPoint.lng}`
                        : `Farmgate verification at ${item.farmer_name}'s pickup location${item.farmer_address ? ` · ${item.farmer_address}` : ''}`}
                    </span>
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
                    {approvalBlockers.length > 0 && (
                      <div className="w-full rounded-md border border-red-500/40 bg-red-500/5 p-3 text-sm text-foreground" role="status">
                        <p className="font-semibold">Approval blocked until these checks pass:</p>
                        <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                          {approvalBlockers.map((reason) => <li key={reason}>{reason}</li>)}
                        </ul>
                      </div>
                    )}
                    <Button size="sm" variant="primary" isLoading={workingItem === item.order_item_id}
                      disabled={approvalBlockers.length > 0 || workingItem !== ''}
                      onClick={() => void submitVerification(item, 'approved')}>
                      Approve allocation
                    </Button>
                    <Button size="sm" variant="outline" isLoading={workingItem === item.order_item_id}
                      disabled={!files[item.order_item_id] || !gps || !qualityNotes[item.order_item_id]?.trim() || !remarks[item.order_item_id]?.trim() || workingItem !== ''}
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
