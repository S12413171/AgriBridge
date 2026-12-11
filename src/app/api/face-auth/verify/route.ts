import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { FACE_MODEL_VERSION, faceAuthEnabled } from '@/lib/face-auth/config'
import { decryptFaceEmbedding } from '@/lib/face-auth/encryption'
import {
  assertFaceVerificationSessionActive,
  callFaceService,
  consumeFaceChallenge,
  grantAdminFaceAuthentication,
  getFaceTemplate,
  readJsonRequest,
  requireAuthenticatedSession,
  updateFaceVerificationTimestamp,
} from '@/lib/face-auth/server'

const schema = z.object({
  challengeId: z.string().min(32).max(64),
  frames: z.array(z.string().min(1).max(5_600_000)).min(8).max(16),
})

export async function POST(request: NextRequest) {
  try {
    if (!faceAuthEnabled()) {
      return NextResponse.json({ error: 'Face verification is disabled.' }, { status: 404 })
    }
    const body = schema.parse(await readJsonRequest(request, 17 * 1024 * 1024))
    const { identity, fingerprint, sessionId } = await requireAuthenticatedSession()
    if (identity.role !== 'admin') {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 })
    }
    await assertFaceVerificationSessionActive(identity.userId, sessionId)
    await consumeFaceChallenge(body.challengeId, identity.userId, fingerprint, 'verify')
    const template = await getFaceTemplate(identity.userId)
    if (!template) {
      return NextResponse.json({ error: 'No facial template is enrolled.' }, { status: 409 })
    }
    if (template.model_version !== FACE_MODEL_VERSION) {
      throw new Error('FACE_MODEL_MISMATCH')
    }
    const embedding = decryptFaceEmbedding(
      Buffer.from(template.encrypted_template.replace(/^\\x/, ''), 'hex'),
      Buffer.from(template.encryption_nonce.replace(/^\\x/, ''), 'hex'),
      Buffer.from(template.encryption_tag.replace(/^\\x/, ''), 'hex'),
      identity.userId,
      template.model_version,
    )
    const serviceResult = await callFaceService('verify', body.frames, [], embedding)
    if (serviceResult.model_version !== FACE_MODEL_VERSION || typeof serviceResult.matched !== 'boolean') {
      throw new Error('FACE_SERVICE_INVALID_RESPONSE')
    }
    if (serviceResult.matched) {
      await updateFaceVerificationTimestamp(identity.userId)
      await grantAdminFaceAuthentication(identity.userId, sessionId)
    }
    return NextResponse.json({ matched: serviceResult.matched })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'UNAUTHENTICATED') {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }
    if (message === 'FACE_PENDING_SESSION_EXPIRED') {
      return NextResponse.json({ error: 'The administrator verification session has expired.' }, { status: 401 })
    }
    if (message === 'INVALID_CHALLENGE') {
      return NextResponse.json({ error: 'The challenge is invalid or has expired.' }, { status: 403 })
    }
    if (message === 'REQUEST_TOO_LARGE') {
      return NextResponse.json({ error: 'The verification request is too large.' }, { status: 413 })
    }
    if (message.startsWith('FACE_CAPTURE_REJECTED')) {
      return NextResponse.json({
        error: 'The capture could not be verified. Adjust the face position or lighting and continue.',
        code: 'FACE_CAPTURE_REJECTED',
        detail: message.slice('FACE_CAPTURE_REJECTED:'.length),
      }, { status: 422 })
    }
    if (message === 'FACE_SERVICE_UNAVAILABLE') {
      return NextResponse.json({ error: 'Face verification is temporarily unavailable.' }, { status: 503 })
    }
    if (error instanceof z.ZodError || message === 'INVALID_JSON') {
      return NextResponse.json({ error: 'Invalid verification request.' }, { status: 400 })
    }
    console.error('Face verification failed.')
    return NextResponse.json({ error: 'Unable to verify the facial capture.' }, { status: 500 })
  }
}
