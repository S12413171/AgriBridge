import { NextRequest, NextResponse } from 'next/server'
import { createAssessmentProof } from '@/lib/quality/proof'
import { qualityAssessmentResultSchema } from '@/types/quality'
import {
  callQualityService,
  getVerifiedFarmerIdentity,
  isDeclaredRequestTooLarge,
  isQualityUploadTooLarge,
} from '@/lib/quality/server'

export const runtime = 'nodejs'
const MAX_MULTIPART_BODY_BYTES = 10 * 1024 * 1024 + 64 * 1024

export async function POST(request: NextRequest) {
  const { identity, response: denied } = await getVerifiedFarmerIdentity()
  if (denied) return denied
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })

  if (isDeclaredRequestTooLarge(request.headers.get('content-length'))) {
    return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
  }

  const reader = request.body?.getReader()
  if (!reader) {
    return NextResponse.json({ error: 'A valid multipart image upload is required' }, { status: 400 })
  }
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > MAX_MULTIPART_BODY_BYTES) {
        await reader.cancel()
        return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
      }
      chunks.push(value)
    }
  } catch {
    return NextResponse.json({ error: 'A valid multipart image upload is required' }, { status: 400 })
  }
  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  const boundedRequest = new Request(request.url, {
    method: 'POST',
    headers: request.headers,
    body,
  })

  let formData: FormData
  try {
    formData = await boundedRequest.formData()
  } catch {
    return NextResponse.json({ error: 'A valid multipart image upload is required' }, { status: 400 })
  }

  const image = formData.get('file')
  if (!(image instanceof File)) {
    return NextResponse.json({ error: 'An image file is required' }, { status: 400 })
  }
  if (image.size === 0) {
    return NextResponse.json({ error: 'The uploaded image is empty' }, { status: 400 })
  }
  if (isQualityUploadTooLarge(image.size)) {
    return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
  }

  const upstreamForm = new FormData()
  upstreamForm.append('file', image, image.name || 'upload')
  const confidence = formData.get('confidence')
  if (typeof confidence === 'string') upstreamForm.append('confidence', confidence)

  const imageBytes = new Uint8Array(await image.arrayBuffer())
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
