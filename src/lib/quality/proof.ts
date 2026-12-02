import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { qualityAssessmentResultSchema, type QualityAssessmentResult } from '@/types/quality'

interface AssessmentProofPayload {
  version: 1
  user_id: string
  image_sha256: string
  issued_at: number
  result: QualityAssessmentResult
}

function proofSecret(): string {
  const secret = process.env.QUALITY_SERVICE_TOKEN
  if (!secret || secret.length < 32) throw new Error('Quality assessment signing is not configured')
  return secret
}

export function createAssessmentProof(userId: string, image: Uint8Array, result: QualityAssessmentResult): string {
  const payload: AssessmentProofPayload = {
    version: 1,
    user_id: userId,
    image_sha256: createHash('sha256').update(image).digest('hex'),
    issued_at: Date.now(),
    result,
  }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', proofSecret()).update(encoded).digest('base64url')
  return `${encoded}.${signature}`
}

export function verifyAssessmentProof(
  proof: string,
  userId: string,
  image: Uint8Array,
): { result: QualityAssessmentResult; imageSha256: string; assessedAt: string } {
  if (proof.length > 2_000_000) throw new Error('Assessment proof is invalid')
  const [encoded, suppliedSignature, extra] = proof.split('.')
  if (!encoded || !suppliedSignature || extra) throw new Error('Assessment proof is invalid')
  const expectedSignature = createHmac('sha256', proofSecret()).update(encoded).digest()
  let actualSignature: Buffer
  try {
    actualSignature = Buffer.from(suppliedSignature, 'base64url')
  } catch {
    throw new Error('Assessment proof is invalid')
  }
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) {
    throw new Error('Assessment proof is invalid')
  }

  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  } catch {
    throw new Error('Assessment proof is invalid')
  }
  if (typeof payload !== 'object' || payload === null) throw new Error('Assessment proof is invalid')
  const fields = payload as Partial<AssessmentProofPayload>
  const now = Date.now()
  if (
    fields.version !== 1 ||
    fields.user_id !== userId ||
    typeof fields.issued_at !== 'number' ||
    fields.issued_at > now + 60_000 ||
    now - fields.issued_at > 30 * 60 * 1000 ||
    typeof fields.image_sha256 !== 'string'
  ) {
    throw new Error('Assessment proof is expired or belongs to a different user')
  }

  const imageSha256 = createHash('sha256').update(image).digest('hex')
  if (imageSha256 !== fields.image_sha256) throw new Error('Assessment does not match the uploaded image')
  const parsedResult = qualityAssessmentResultSchema.safeParse(fields.result)
  if (!parsedResult.success) throw new Error('Assessment proof contains invalid model results')
  return {
    result: parsedResult.data,
    imageSha256,
    assessedAt: new Date(fields.issued_at).toISOString(),
  }
}
