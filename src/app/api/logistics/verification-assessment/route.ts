import { NextRequest, NextResponse } from 'next/server'
import {
  UploadBodyTooLargeError,
  callQualityService,
  isQualityUploadTooLarge,
  readBoundedMultipartFormData,
} from '@/lib/quality/server'
import { createAssessmentProof } from '@/lib/quality/proof'
import { createClient } from '@/lib/supabase/server'
import { yoloQualityAssessmentSchema } from '@/types/quality'
import { getUploadedImageExtension } from '@/lib/inventory/images'
import {
  IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
  MAX_IMAGE_UPLOAD_BYTES,
} from '@/lib/http/upload-limits'
import {
  AssistantImageValidationError,
  validateAndNormalizeAssistantImage,
  type ValidatedAssistantImage,
} from '@/lib/ai/assistant-image'
import {
  combineQualityAssessment,
  createManualReviewAssessment,
  inspectQualityImageWithGemini,
} from '@/lib/quality/hybrid-assessment'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'

export const runtime = 'nodejs'
export const maxDuration = 180
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function POST(request: NextRequest) {
  const authorization = await getAdminFaceAuthorization()
  if (!authorization.identity) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status })
  }
  const identity = authorization.identity
  let formData: FormData
  try {
    formData = await readBoundedMultipartFormData(request)
  } catch (error) {
    if (error instanceof UploadBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 })
    }
    return NextResponse.json({ error: 'A valid multipart image upload is required.' }, { status: 400 })
  }
  const orderId = formData.get('order_id')
  const orderItemId = formData.get('order_item_id')
  if (typeof orderId !== 'string' || !uuidPattern.test(orderId)
    || typeof orderItemId !== 'string' || !uuidPattern.test(orderItemId)) {
    return NextResponse.json({ error: 'A valid order and allocation are required for assessment.' }, { status: 400 })
  }
  const supabase = await createClient()
  const { data: context, error: contextError } = await supabase.rpc(
    'get_marketplace_consignment_verification_context',
    { p_order_id: orderId },
  )
  if (contextError || !isRecord(context) || !Array.isArray(context.items)) {
    if (contextError) console.error(`Verification assessment context failed (${contextError.code || 'unknown'}): ${contextError.message}`)
    return NextResponse.json({ error: 'Unable to validate the order allocation for assessment.' }, { status: 503 })
  }
  const allocation = context.items.find((candidate) =>
    isRecord(candidate) && candidate.order_item_id === orderItemId,
  )
  if (!isRecord(allocation) || typeof allocation.product_name !== 'string') {
    return NextResponse.json({ error: 'The product allocation was not found on this order.' }, { status: 404 })
  }
  if (allocation.product_name_snapshot_source !== 'order_time'
    && allocation.product_name_snapshot_source !== 'legacy_catalog_backfill') {
    return NextResponse.json({
      error: 'This allocation has no saved expected-product snapshot and cannot be approved for physical verification.',
    }, { status: 409 })
  }
  if (context.status !== 'ready_for_pickup' && context.status !== 'rejected') {
    return NextResponse.json({ error: 'This order is not ready for physical verification.' }, { status: 409 })
  }
  const files = formData.getAll('file')
  const image = files.length === 1 ? files[0] : null
  if (!(image instanceof File) || image.size === 0) {
    return NextResponse.json({ error: 'A non-empty inspection image is required.' }, { status: 400 })
  }
  if (isQualityUploadTooLarge(image.size)) {
    return NextResponse.json({ error: IMAGE_UPLOAD_TOO_LARGE_MESSAGE }, { status: 413 })
  }
  const bytes = new Uint8Array(await image.arrayBuffer())
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.type)
    || !getUploadedImageExtension(image.type, bytes)) {
    return NextResponse.json({ error: 'Use a JPEG, PNG, or WebP inspection image.' }, { status: 415 })
  }
  let normalizedImage: ValidatedAssistantImage
  try {
    normalizedImage = await validateAndNormalizeAssistantImage(image, MAX_IMAGE_UPLOAD_BYTES)
  } catch (error) {
    if (!(error instanceof AssistantImageValidationError)) throw error
    return NextResponse.json(
      { error: error.reason === 'too_large' ? IMAGE_UPLOAD_TOO_LARGE_MESSAGE : error.message },
      { status: error.reason === 'too_large' ? 413 : 400 },
    )
  }
  const declaredVegetable = allocation.product_name

  const normalizedBytes = new ArrayBuffer(normalizedImage.bytes.byteLength)
  new Uint8Array(normalizedBytes).set(normalizedImage.bytes)
  const assessmentForm = new FormData()
  assessmentForm.append('file', new File([normalizedBytes], 'consignment-inspection.jpg', { type: 'image/jpeg' }))
  const scope = { orderId, orderItemId }
  const result = await callQualityService(
    '/api/quality/predict',
    { method: 'POST', body: assessmentForm },
    async (rawResult) => {
      const parsed = yoloQualityAssessmentSchema.safeParse(rawResult)
      if (!parsed.success) throw new Error('Quality service returned an invalid response')
      const validation = await inspectQualityImageWithGemini(normalizedImage, declaredVegetable)
      const result = combineQualityAssessment(parsed.data, declaredVegetable, validation)
      const proof = createAssessmentProof(identity.userId, bytes, result, 'admin_verification', scope)
      return {
        ...result,
        assessment_proof: proof,
        assessment_expires_at: new Date(Date.now() + 4 * 60 * 1000 + 59 * 1000).toISOString(),
      }
    },
  )
  if (result.status === 200) return result

  const manualAssessment = createManualReviewAssessment(declaredVegetable, {
    width: normalizedImage.width,
    height: normalizedImage.height,
  })
  const proof = createAssessmentProof(
    identity.userId,
    bytes,
    manualAssessment,
    'admin_verification',
    scope,
  )
  return NextResponse.json({
    ...manualAssessment,
    assessment_proof: proof,
    assessment_expires_at: new Date(Date.now() + 4 * 60 * 1000 + 59 * 1000).toISOString(),
  })
}
