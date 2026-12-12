import { NextRequest, NextResponse } from 'next/server'
import { createAssessmentProof } from '@/lib/quality/proof'
import { yoloQualityAssessmentSchema } from '@/types/quality'
import { getUploadedImageExtension } from '@/lib/inventory/images'
import {
  IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
  MAX_IMAGE_UPLOAD_BYTES,
} from '@/lib/http/upload-limits'
import {
  UploadBodyTooLargeError,
  callQualityService,
  getVerifiedFarmerIdentity,
  isQualityUploadTooLarge,
  readBoundedMultipartFormData,
} from '@/lib/quality/server'
import {
  AssistantImageValidationError,
  validateAndNormalizeAssistantImage,
  type ValidatedAssistantImage,
} from '@/lib/ai/assistant-image'
import {
  combineQualityAssessment,
  inspectQualityImageWithGemini,
  isFarmerListingAssessmentEligible,
} from '@/lib/quality/hybrid-assessment'

export const runtime = 'nodejs'
export const maxDuration = 180

export async function POST(request: NextRequest) {
  const { identity, response: denied } = await getVerifiedFarmerIdentity()
  if (denied) return denied
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })

  let formData: FormData
  try {
    formData = await readBoundedMultipartFormData(request)
  } catch (error) {
    if (error instanceof UploadBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 })
    }
    return NextResponse.json({ error: 'A valid multipart image upload is required' }, { status: 400 })
  }

  const files = formData.getAll('file')
  const image = files.length === 1 ? files[0] : null
  if (!(image instanceof File)) {
    return NextResponse.json({ error: 'An image file is required' }, { status: 400 })
  }
  if (image.size === 0) {
    return NextResponse.json({ error: 'The uploaded image is empty' }, { status: 400 })
  }
  if (isQualityUploadTooLarge(image.size)) {
    return NextResponse.json({ error: IMAGE_UPLOAD_TOO_LARGE_MESSAGE }, { status: 413 })
  }
  const imageBytes = new Uint8Array(await image.arrayBuffer())
  if (!getUploadedImageExtension(image.type, imageBytes)) {
    return NextResponse.json({ error: 'Choose a valid JPEG, PNG, or WebP image.' }, { status: 415 })
  }
  const declaredVegetableValue = formData.get('declared_vegetable')
  if (declaredVegetableValue !== null
    && (typeof declaredVegetableValue !== 'string' || declaredVegetableValue.trim().length > 120)) {
    return NextResponse.json({ error: 'Declared vegetable must be 120 characters or fewer.' }, { status: 400 })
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
  const declaredVegetable = typeof declaredVegetableValue === 'string'
    ? declaredVegetableValue.trim() || null
    : null

  const normalizedBytes = new ArrayBuffer(normalizedImage.bytes.byteLength)
  new Uint8Array(normalizedBytes).set(normalizedImage.bytes)
  const upstreamForm = new FormData()
  upstreamForm.append('file', new File([normalizedBytes], 'quality-assessment.jpg', { type: 'image/jpeg' }))
  const confidence = formData.get('confidence')
  if (typeof confidence === 'string') upstreamForm.append('confidence', confidence)

  return callQualityService(
    '/api/quality/predict',
    { method: 'POST', body: upstreamForm },
    async (body) => {
      const parsed = yoloQualityAssessmentSchema.safeParse(body)
      if (!parsed.success) throw new Error('Quality service returned an invalid response')
      const validation = await inspectQualityImageWithGemini(normalizedImage, declaredVegetable)
      const result = combineQualityAssessment(parsed.data, declaredVegetable, validation)
      return {
        ...result,
        assessment_proof: isFarmerListingAssessmentEligible(result)
          ? createAssessmentProof(identity.userId, imageBytes, result, 'farmer_listing')
          : null,
      }
    },
  )
}
