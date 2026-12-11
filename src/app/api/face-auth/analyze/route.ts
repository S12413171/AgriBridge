import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { faceAuthEnabled } from '@/lib/face-auth/config'
import {
  analyzeFaceLiveness,
  assertFaceVerificationSessionActive,
  consumeFaceObservationBudget,
  readJsonRequest,
  requireAuthenticatedSession,
  validateFaceChallengeForObservation,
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
    await validateFaceChallengeForObservation(body.challengeId, identity.userId, fingerprint)
    await consumeFaceObservationBudget(body.challengeId, identity.userId, fingerprint)
    const observation = await analyzeFaceLiveness(body.frames)
    return NextResponse.json(observation)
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
      return NextResponse.json({ error: 'The observation request is too large.' }, { status: 413 })
    }
    if (message === 'FACE_OBSERVATION_RATE_LIMITED') {
      return NextResponse.json(
        { error: 'Face observations are temporarily rate limited.' },
        { status: 429, headers: { 'Retry-After': '1' } },
      )
    }
    if (message.startsWith('FACE_CAPTURE_REJECTED')) {
      return NextResponse.json({
        error: 'The current face observation is not suitable yet.',
        code: 'FACE_CAPTURE_REJECTED',
        detail: message.slice('FACE_CAPTURE_REJECTED:'.length),
      }, { status: 422 })
    }
    if (message === 'FACE_SERVICE_UNAVAILABLE') {
      return NextResponse.json({ error: 'Face verification is temporarily unavailable.' }, { status: 503 })
    }
    if (error instanceof z.ZodError || message === 'INVALID_JSON') {
      return NextResponse.json({ error: 'Invalid face observation request.' }, { status: 400 })
    }
    console.error('Face observation failed.')
    return NextResponse.json({ error: 'Unable to analyze the current face observation.' }, { status: 500 })
  }
}
