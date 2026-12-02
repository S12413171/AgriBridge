import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import {
  UploadBodyTooLargeError,
  callQualityService,
  isQualityUploadTooLarge,
  readBoundedMultipartFormData,
} from '@/lib/quality/server'
import { createAssessmentProof } from '@/lib/quality/proof'
import { qualityAssessmentResultSchema } from '@/types/quality'
import { getUploadedImageExtension } from '@/lib/inventory/images'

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

  const assessmentForm = new FormData()
  assessmentForm.append('file', image, image.name || 'consignment-inspection')
  return callQualityService(
    '/api/quality/predict',
    { method: 'POST', body: assessmentForm },
    (result) => {
      const parsed = qualityAssessmentResultSchema.safeParse(result)
      if (!parsed.success) throw new Error('Quality service returned an invalid response')
      return {
        ...parsed.data,
        assessment_proof: createAssessmentProof(identity.userId, bytes, parsed.data),
      }
    },
  )
}
