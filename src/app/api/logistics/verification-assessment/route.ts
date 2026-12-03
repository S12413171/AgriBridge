import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import {
  UploadBodyTooLargeError,
  callQualityService,
  isQualityUploadTooLarge,
  readBoundedMultipartFormData,
} from '@/lib/quality/server'
import { createAssessmentProof } from '@/lib/quality/proof'
import { yoloQualityAssessmentSchema } from '@/types/quality'
import { getUploadedImageExtension } from '@/lib/inventory/images'
import {
  AssistantImageValidationError,
  validateAndNormalizeAssistantImage,
  type ValidatedAssistantImage,
} from '@/lib/ai/assistant-image'
import {
  combineQualityAssessment,
  inspectQualityImageWithGemini,
} from '@/lib/quality/hybrid-assessment'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only administrators can assess consignment evidence.' }, { status: 403 })
  }
  let formData: FormData
  try {
    formData = await readBoundedMultipartFormData(request)
  } catch (error) {
    if (error instanceof UploadBodyTooLargeError) {
      return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
    }
    return NextResponse.json({ error: 'A valid multipart image upload is required.' }, { status: 400 })
  }
  const files = formData.getAll('file')
  const image = files.length === 1 ? files[0] : null
  if (!(image instanceof File) || image.size === 0) {
    return NextResponse.json({ error: 'A non-empty inspection image is required.' }, { status: 400 })
  }
  if (isQualityUploadTooLarge(image.size)) {
    return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
  }
  const bytes = new Uint8Array(await image.arrayBuffer())
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.type)
    || !getUploadedImageExtension(image.type, bytes)) {
    return NextResponse.json({ error: 'Use a JPEG, PNG, or WebP inspection image.' }, { status: 415 })
  }
  const declaredVegetableValue = formData.get('declared_vegetable')
  if (declaredVegetableValue !== null
    && (typeof declaredVegetableValue !== 'string' || declaredVegetableValue.trim().length > 120)) {
    return NextResponse.json({ error: 'Declared vegetable must be 120 characters or fewer.' }, { status: 400 })
  }
  let normalizedImage: ValidatedAssistantImage
  try {
    normalizedImage = await validateAndNormalizeAssistantImage(image, 10 * 1024 * 1024)
  } catch (error) {
    if (!(error instanceof AssistantImageValidationError)) throw error
    return NextResponse.json({ error: error.message }, { status: error.reason === 'too_large' ? 413 : 400 })
  }
  const declaredVegetable = typeof declaredVegetableValue === 'string'
    ? declaredVegetableValue.trim() || null
    : null

  const normalizedBytes = new ArrayBuffer(normalizedImage.bytes.byteLength)
  new Uint8Array(normalizedBytes).set(normalizedImage.bytes)
  const assessmentForm = new FormData()
  assessmentForm.append('file', new File([normalizedBytes], 'consignment-inspection.jpg', { type: 'image/jpeg' }))
  return callQualityService(
    '/api/quality/predict',
    { method: 'POST', body: assessmentForm },
    async (rawResult) => {
      const parsed = yoloQualityAssessmentSchema.safeParse(rawResult)
      if (!parsed.success) throw new Error('Quality service returned an invalid response')
      const validation = await inspectQualityImageWithGemini(normalizedImage, declaredVegetable)
      const result = combineQualityAssessment(parsed.data, declaredVegetable, validation)
      return {
        ...result,
        assessment_proof: createAssessmentProof(identity.userId, bytes, result, 'admin_verification'),
      }
    },
  )
}
