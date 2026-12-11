import { NextResponse } from 'next/server'
import {
  clearFaceVerificationSession,
  requireAuthenticatedSession,
  revokeAdminFaceAuthentication,
} from '@/lib/face-auth/server'
import { createClient } from '@/lib/supabase/server'

export async function POST() {
  try {
    const session = await requireAuthenticatedSession()
    if (session.identity.role === 'admin') {
      await Promise.all([
        revokeAdminFaceAuthentication(session.identity.userId, session.sessionId, 'logout'),
        clearFaceVerificationSession(session.identity.userId, session.sessionId),
      ])
    }
  } catch {
    // Logout remains best-effort for an already-invalid session.
  }

  const supabase = await createClient()
  const { error } = await supabase.auth.signOut()
  if (error) {
    return NextResponse.json({ error: 'Unable to complete logout.' }, { status: 500 })
  }
  return NextResponse.json({ signedOut: true })
}
