import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { faceAuthEnabled } from '@/lib/face-auth/config'
import {
  createFaceChallenge,
  getFaceTemplate,
  requireAuthenticatedSession,
} from '@/lib/face-auth/server'

const schema = z.object({
  purpose: z.literal('verify'),
})

export async function POST(request: NextRequest) {
  try {
    if (!faceAuthEnabled()) {
      return NextResponse.json({ error: 'Face verification is disabled.' }, { status: 404 })
    }
    const body = schema.parse(await request.json())
    const { identity, fingerprint, sessionId } = await requireAuthenticatedSession()
    if (identity.role !== 'admin') {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 })
    }
    const template = await getFaceTemplate(identity.userId)
    if (!template) {
      return NextResponse.json({ error: 'No facial template is enrolled.' }, { status: 409 })
    }
    const challenge = await createFaceChallenge(identity.userId, fingerprint, body.purpose, sessionId)
    return NextResponse.json({
      id: challenge.id,
      purpose: challenge.purpose,
      expiresAt: challenge.expiresAt,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'UNAUTHENTICATED') {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }
    if (message === 'FACE_PENDING_SESSION_EXPIRED') {
      return NextResponse.json({ error: 'The administrator verification session has expired.' }, { status: 401 })
    }
    if (message === 'RATE_LIMITED') {
      return NextResponse.json({ error: 'Too many face verification attempts. Try again later.' }, { status: 429 })
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Invalid challenge request.' }, { status: 400 })
    }
    console.error('Face challenge issuance failed.')
    return NextResponse.json({ error: 'Unable to issue a face verification challenge.' }, { status: 500 })
  }
}
