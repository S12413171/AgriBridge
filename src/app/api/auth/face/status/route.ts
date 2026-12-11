import { NextResponse } from 'next/server'
import {
  getAdminFaceGrantStatus,
  requireAuthenticatedSession,
} from '@/lib/face-auth/server'

export async function GET() {
  try {
    const session = await requireAuthenticatedSession()
    if (session.identity.role !== 'admin') {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 })
    }
    const status = await getAdminFaceGrantStatus(
      session.identity.userId,
      session.sessionId,
    )
    return NextResponse.json({
      authenticated: true,
      role: session.identity.role,
      faceGranted: status.granted,
      grantExpiresAt: status.expiresAt,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'UNAUTHENTICATED') {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }
    console.error('Admin facial authentication status lookup failed.')
    return NextResponse.json({ error: 'Unable to verify facial authentication.' }, { status: 503 })
  }
}
