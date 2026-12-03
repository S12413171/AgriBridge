import { createHash, randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { verifyAssessmentProof } from '@/lib/quality/proof'
import { getUploadedImageExtension } from '@/lib/inventory/images'
import {
  UploadBodyTooLargeError,
  readBoundedMultipartFormData,
} from '@/lib/quality/server'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const supportedProduce = /(potato|bitter[ -]?gourd|brinjal|eggplant|capsicum|bell[ -]?pepper|onion|pointed[ -]?gourd|parwal|tomato)/i
const evidenceBucket = 'agribridge-consignments'
const maxImageBytes = 10 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorResponse(message: string, code: string) {
  if (code === 'PGRST202' || code === '42P01' || code === 'PGRST205') {
    return NextResponse.json(
      { error: 'Physical verification is not deployed. Apply migration 015 after migration 014.' },
      { status: 503 },
    )
  }
  if (message.includes('VERIFICATION_ROLE_REQUIRED')) {
    return NextResponse.json({ error: 'Only an authorized administrator can record physical verification.' }, { status: 403 })
  }
  if (message.includes('VERIFICATION_POINT_NOT_AUTHORIZED')) {
    return NextResponse.json({ error: 'The selected verification point is inactive or is not assigned to you.' }, { status: 403 })
  }
  if (message.includes('VERIFICATION_DISCREPANCY_REQUIRES_REJECTION')) {
    return NextResponse.json({ error: 'Product identity and quantity discrepancies must be rejected for resolution.' }, { status: 409 })
  }
  if (message.includes('VERIFICATION_RESOLUTION_REQUIRED')) {
    return NextResponse.json({ error: 'Record a replacement or corrective-action resolution before re-verifying this rejected allocation.' }, { status: 409 })
  }
  if (message.includes('VERIFICATION_ORDER_NOT_READY')) {
    return NextResponse.json({ error: 'This order is not ready for physical verification.' }, { status: 409 })
  }
  if (message.includes('VERIFICATION_AI_ASSESSMENT_REQUIRED')) {
    return NextResponse.json({ error: 'A new YOLO assessment is required for this supported vegetable.' }, { status: 400 })
  }
  if (message.includes('VERIFICATION_MANUAL_INSPECTION_REQUIRED')) {
    return NextResponse.json({ error: 'Unsupported produce must use manual inspection without a YOLO decision.' }, { status: 400 })
  }
  if (message.includes('VERIFICATION_PICKUP_COORDINATES_REQUIRED')) {
    return NextResponse.json({ error: 'The farmer pickup location has no saved coordinates.' }, { status: 409 })
  }
  if (message.includes('VERIFICATION_DEVICE_LOCATION_TOO_FAR')) {
    return NextResponse.json({ error: 'The verifier device is outside the configured inspection-location radius.' }, { status: 409 })
  }
  if (message.includes('VERIFICATION_INPUT_INVALID') || message.includes('VERIFICATION_ALLOCATION_NOT_FOUND')
    || message.includes('VERIFICATION_POINT_INVALID')) {
    return NextResponse.json({ error: 'The physical verification details are invalid or no longer match the order.' }, { status: 400 })
  }
  return null
}

export async function GET(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin' && identity.role !== 'buyer') {
    return NextResponse.json({ error: 'Only the order buyer or an administrator can view verification records.' }, { status: 403 })
  }

  const orderId = request.nextUrl.searchParams.get('order_id')
  if (!orderId || !uuidPattern.test(orderId)) {
    return NextResponse.json({ error: 'A valid order_id is required.' }, { status: 400 })
  }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_marketplace_consignment_verification_context', {
    p_order_id: orderId,
  })
  if (error) {
    const mapped = errorResponse(error.message || '', error.code || '')
    if (mapped) return mapped
    console.error(`Verification context lookup failed (${error.code || 'unknown'}): ${error.message}`)
    return NextResponse.json({ error: 'Unable to load physical verification records.' }, { status: 500 })
  }
  return NextResponse.json(data)
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only administrators can record physical verification.' }, { status: 403 })
  }
  let formData: FormData
  try {
    formData = await readBoundedMultipartFormData(request)
  } catch (error) {
    if (error instanceof UploadBodyTooLargeError) {
      return NextResponse.json({ error: 'Verification upload exceeds the 10 MB limit.' }, { status: 413 })
    }
    return NextResponse.json({ error: 'A valid multipart verification submission is required.' }, { status: 400 })
  }
  const files = formData.getAll('file')
  const file = files.length === 1 ? files[0] : null
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'A non-empty inspection image is required.' }, { status: 400 })
  }
  if (file.size > maxImageBytes) {
    return NextResponse.json({ error: 'A non-empty inspection image up to 10 MB is required.' }, { status: 413 })
  }
  const extension = file.type === 'image/jpeg' ? 'jpg'
    : file.type === 'image/png' ? 'png'
      : file.type === 'image/webp' ? 'webp' : null
  if (!extension) return NextResponse.json({ error: 'Use a JPEG, PNG, or WebP inspection image.' }, { status: 415 })
  const imageBytes = new Uint8Array(await file.arrayBuffer())
  if (!getUploadedImageExtension(file.type, imageBytes)) {
    return NextResponse.json({ error: 'The inspection image content does not match its declared type.' }, { status: 415 })
  }

  const orderId = formData.get('order_id')
  const orderItemId = formData.get('order_item_id')
  const decision = formData.get('decision')
  const observedName = formData.get('observed_product_name')
  const identityMatches = formData.get('identity_matches')
  const measuredText = formData.get('measured_quantity')
  const measured = typeof measuredText === 'string' && measuredText.trim() !== ''
    ? Number(measuredText)
    : Number.NaN
  const qualityNotes = formData.get('manual_quality_notes')
  const remarks = formData.get('remarks')
  const locationType = formData.get('location_type')
  const pointId = formData.get('verification_point_id')
  const deviceLatText = formData.get('device_lat')
  const deviceLngText = formData.get('device_lng')
  const deviceLat = typeof deviceLatText === 'string' && deviceLatText.trim() !== ''
    ? Number(deviceLatText)
    : Number.NaN
  const deviceLng = typeof deviceLngText === 'string' && deviceLngText.trim() !== ''
    ? Number(deviceLngText)
    : Number.NaN
  const proof = formData.get('assessment_proof')

  if (typeof orderId !== 'string' || !uuidPattern.test(orderId)
    || typeof orderItemId !== 'string' || !uuidPattern.test(orderItemId)
    || (decision !== 'approved' && decision !== 'rejected')
    || typeof observedName !== 'string' || !observedName.trim()
    || (identityMatches !== 'true' && identityMatches !== 'false')
    || !Number.isFinite(measured) || measured < 0
    || typeof qualityNotes !== 'string' || !qualityNotes.trim()
    || typeof remarks !== 'string' || !remarks.trim()
    || (locationType !== 'registered_point' && locationType !== 'farmer_pickup')
    || (locationType === 'registered_point' && (typeof pointId !== 'string' || !uuidPattern.test(pointId)))
    || (locationType === 'farmer_pickup' && pointId !== null && pointId !== '')
    || !Number.isFinite(deviceLat) || deviceLat < -90 || deviceLat > 90
    || !Number.isFinite(deviceLng) || deviceLng < -180 || deviceLng > 180) {
    return NextResponse.json({ error: 'One or more verification fields are invalid.' }, { status: 400 })
  }

  const imageSha256 = createHash('sha256').update(imageBytes).digest('hex')
  const supabase = await createClient()
  const { data: context, error: contextError } = await supabase.rpc(
    'get_marketplace_consignment_verification_context',
    { p_order_id: orderId },
  )
  if (contextError || !isRecord(context) || !Array.isArray(context.items)) {
    if (contextError) {
      const mapped = errorResponse(contextError.message || '', contextError.code || '')
      if (mapped) return mapped
      console.error(`Verification order lookup failed (${contextError.code || 'unknown'}): ${contextError.message}`)
    }
    return NextResponse.json({ error: 'Unable to validate this order allocation.' }, { status: 500 })
  }
  const item = context.items.find((candidate) =>
    isRecord(candidate) && candidate.order_item_id === orderItemId,
  )
  if (!isRecord(item) || typeof item.product_name !== 'string') {
    return NextResponse.json({ error: 'The product allocation was not found on this order.' }, { status: 404 })
  }

  const requiresModelAssessment = supportedProduce.test(item.product_name)
  let qualityAssessment: Record<string, unknown> | null = null
  if (requiresModelAssessment) {
    if (proof === null) {
      qualityAssessment = {
        assessment_status: 'independent_validation_unavailable',
        model_version: 'manual-review-only',
        automated_summary_authoritative: false,
        manual_review_required: true,
      }
    } else {
      if (typeof proof !== 'string') {
        return NextResponse.json({ error: 'The inspection assessment proof is invalid.' }, { status: 400 })
      }
      try {
        const verified = verifyAssessmentProof(proof, identity.userId, imageBytes, 'admin_verification', item.product_name)
        qualityAssessment = {
          ...verified.result,
          image_sha256: verified.imageSha256,
          assessed_at: verified.assessedAt,
          automated_summary_authoritative: false,
        }
      } catch (proofError) {
        return NextResponse.json({
          error: proofError instanceof Error ? proofError.message : 'The inspection assessment proof is invalid.',
        }, { status: 400 })
      }
    }
  } else if (proof !== null) {
    return NextResponse.json({ error: 'Unsupported produce must be verified by manual physical inspection.' }, { status: 400 })
  }

  const verificationId = randomUUID()
  const evidencePath = `${orderId}/${orderItemId}/${verificationId}.${extension}`
  const { error: uploadError } = await supabase.storage
    .from(evidenceBucket)
    .upload(evidencePath, imageBytes, { contentType: file.type, upsert: false })
  if (uploadError) {
    console.error(`Consignment evidence upload failed (${uploadError.statusCode || 'unknown'}): ${uploadError.message}`)
    return NextResponse.json(
      { error: 'Private evidence storage is unavailable. Apply migration 015 and verify Storage permissions.' },
      { status: 503 },
    )
  }

  const { data, error } = await getSupabaseAdmin().rpc('record_marketplace_consignment_verification', {
    p_verifier_user_id: identity.userId,
    p_verification_id: verificationId,
    p_order_id: orderId,
    p_order_item_id: orderItemId,
    p_decision: decision,
    p_observed_product_name: observedName.trim().slice(0, 120),
    p_identity_matches: identityMatches === 'true',
    p_measured_quantity: measured,
    p_manual_quality_notes: qualityNotes.trim().slice(0, 2000),
    p_remarks: remarks.trim().slice(0, 2000),
    p_verification_point_id: locationType === 'registered_point' ? pointId : null,
    p_location_type: locationType,
    p_device_lat: deviceLat,
    p_device_lng: deviceLng,
    p_new_quality_assessment: qualityAssessment,
    p_evidence_path: evidencePath,
    p_evidence_sha256: imageSha256,
  })
  if (error) {
    const { error: cleanupError } = await getSupabaseAdmin().storage.from(evidenceBucket).remove([evidencePath])
    if (cleanupError) {
      console.error(`Orphaned consignment evidence cleanup failed (${cleanupError.statusCode || 'unknown'}): ${cleanupError.message}`)
    }
    const mapped = errorResponse(error.message || '', error.code || '')
    if (mapped) return mapped
    console.error(`Physical verification write failed (${error.code || 'unknown'}): ${error.message}`)
    return NextResponse.json({ error: 'Unable to save the physical verification.' }, { status: 500 })
  }
  return NextResponse.json(data, { status: 201 })
}
