import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { canonicalSupportedVegetableKey, matchesExpectedCommodity } from './identity'
import {
  qualityAssessmentResultSchema,
  type QualityAssessmentResult,
} from '@/types/quality'

export type AssessmentProofPurpose = 'farmer_listing' | 'admin_verification'

export interface AdminVerificationAssessmentScope {
  orderId: string
  orderItemId: string
}

interface AssessmentProofPayload {
  version: 2 | 3
  purpose: AssessmentProofPurpose
  user_id: string
  image_sha256: string
  issued_at: number
  allocation_scope?: { order_id: string; order_item_id: string } | null
  result: QualityAssessmentResult
}

function proofSecret(): string {
  const secret = process.env.QUALITY_SERVICE_TOKEN
  if (!secret || secret.length < 32) throw new Error('Quality assessment signing is not configured')
  return secret
}

export function createAssessmentProof(
  userId: string,
  image: Uint8Array,
  result: QualityAssessmentResult,
  purpose: AssessmentProofPurpose = 'farmer_listing',
  scope?: AdminVerificationAssessmentScope,
): string {
  const parsedResult = qualityAssessmentResultSchema.safeParse(result)
  if (!parsedResult.success) throw new Error('Assessment proof contains invalid model results')
  if (purpose === 'admin_verification'
    && (!scope?.orderId.trim() || !scope.orderItemId.trim())) {
    throw new Error('Admin verification assessments must be bound to an order allocation.')
  }
  if (purpose === 'farmer_listing' && parsedResult.data.assessment_status !== 'consistent_assessment') {
    throw new Error('Only a consistent, independently checked assessment can be attached to a farmer listing.')
  }
  const payload: AssessmentProofPayload = {
    version: purpose === 'admin_verification' ? 3 : 2,
    purpose,
    user_id: userId,
    image_sha256: createHash('sha256').update(image).digest('hex'),
    issued_at: Date.now(),
    ...(purpose === 'admin_verification' && scope
      ? { allocation_scope: { order_id: scope.orderId, order_item_id: scope.orderItemId } }
      : {}),
    result: parsedResult.data,
  }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', proofSecret()).update(encoded).digest('base64url')
  return `${encoded}.${signature}`
}

export function verifyAssessmentProof(
  proof: string,
  userId: string,
  image: Uint8Array,
  purpose: AssessmentProofPurpose = 'farmer_listing',
  declaredVegetable?: string,
  scope?: AdminVerificationAssessmentScope,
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
    fields.version !== (purpose === 'admin_verification' ? 3 : 2) ||
    fields.purpose !== purpose ||
    fields.user_id !== userId ||
    typeof fields.issued_at !== 'number' ||
    fields.issued_at > now + 60_000 ||
    now - fields.issued_at > (purpose === 'admin_verification' ? 5 : 30) * 60 * 1000 ||
    typeof fields.image_sha256 !== 'string'
  ) {
    throw new Error('Assessment proof is expired or belongs to a different user')
  }
  if (purpose === 'admin_verification') {
    const expectedScope = scope
      ? { order_id: scope.orderId, order_item_id: scope.orderItemId }
      : null
    if (JSON.stringify(fields.allocation_scope) !== JSON.stringify(expectedScope)) {
      throw new Error('Assessment proof belongs to a different order allocation.')
    }
  } else if (fields.allocation_scope != null) {
    throw new Error('Farmer listing assessment proofs cannot be bound to an admin allocation.')
  }

  const imageSha256 = createHash('sha256').update(image).digest('hex')
  if (imageSha256 !== fields.image_sha256) throw new Error('Assessment does not match the uploaded image')
  const parsedResult = qualityAssessmentResultSchema.safeParse(fields.result)
  if (!parsedResult.success) throw new Error('Assessment proof contains invalid model results')
  if (purpose === 'farmer_listing' && parsedResult.data.assessment_status !== 'consistent_assessment') {
    throw new Error('A non-consistent assessment cannot be attached to a farmer listing.')
  }
  if (declaredVegetable) {
    const declaredKey = canonicalSupportedVegetableKey(declaredVegetable)
    if (!parsedResult.data.declared_vegetable
      || !matchesExpectedCommodity(parsedResult.data.declared_vegetable, declaredVegetable)) {
      throw new Error('Assessment was created for a different declared vegetable.')
    }
    if (purpose === 'farmer_listing') {
      const detectedKeys = [...new Set(parsedResult.data.detected_vegetables.map(canonicalSupportedVegetableKey))]
      const geminiKeys = [...new Set(parsedResult.data.gemini_vegetables.map(canonicalSupportedVegetableKey))]
      if (!declaredKey
        || detectedKeys.length !== 1 || detectedKeys[0] !== declaredKey
        || geminiKeys.length !== 1 || geminiKeys[0] !== declaredKey) {
        throw new Error('Assessment identity must match the farmer-declared listing vegetable.')
      }
    }
  }
  return {
    result: parsedResult.data,
    imageSha256,
    assessedAt: new Date(fields.issued_at).toISOString(),
  }
}
