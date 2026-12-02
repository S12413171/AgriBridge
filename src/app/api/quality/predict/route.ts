import { NextRequest, NextResponse } from 'next/server'
import { createAssessmentProof } from '@/lib/quality/proof'
import { qualityAssessmentResultSchema } from '@/types/quality'
import { getUploadedImageExtension } from '@/lib/inventory/images'
import {
  UploadBodyTooLargeError,
  callQualityService,
  getVerifiedFarmerIdentity,
  isQualityUploadTooLarge,
  readBoundedMultipartFormData,
} from '@/lib/quality/server'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  const { identity, response: denied } = await getVerifiedFarmerIdentity()
  if (denied) return denied
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })

  let formData: FormData
  try {
    formData = await readBoundedMultipartFormData(request)
  } catch (error) {
    if (error instanceof UploadBodyTooLargeError) {
      return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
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
    return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
  }
  const imageBytes = new Uint8Array(await image.arrayBuffer())
  if (!getUploadedImageExtension(image.type, imageBytes)) {
    return NextResponse.json({ error: 'Choose a valid JPEG, PNG, or WebP image.' }, { status: 415 })
  }

  const upstreamForm = new FormData()
  upstreamForm.append('file', image, image.name || 'upload')
  const confidence = formData.get('confidence')
  if (typeof confidence === 'string') upstreamForm.append('confidence', confidence)

  return callQualityService(
    '/api/quality/predict',
    { method: 'POST', body: upstreamForm },
    (body) => {
      const parsed = qualityAssessmentResultSchema.safeParse(body)
      if (!parsed.success) throw new Error('Quality service returned an invalid response')
      return {
        ...parsed.data,
        assessment_proof: createAssessmentProof(identity.userId, imageBytes, parsed.data),
      }
    },
  )
}
