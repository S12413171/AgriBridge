import { NextResponse } from 'next/server'
import { faceAuthEnabled, getFaceServiceConfig } from '@/lib/face-auth/config'
import {
  getAdminFaceGrantStatus,
  getFaceTemplate,
  requireAuthenticatedSession,
} from '@/lib/face-auth/server'

export async function GET() {
  try {
    const { identity, sessionId } = await requireAuthenticatedSession()
    if (identity.role !== 'admin') {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 })
    }
    if (!faceAuthEnabled()) {
      return NextResponse.json({ enabled: false, enrolled: false, serviceAvailable: false })
    }
    const template = await getFaceTemplate(identity.userId)
    let serviceAvailable = false
    try {
      const { serviceUrl, serviceToken } = getFaceServiceConfig()
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 2_000)
      const response = await fetch(`${serviceUrl}/health`, {
        headers: { Authorization: `Bearer ${serviceToken}` },
        cache: 'no-store',
        signal: controller.signal,
      })
      clearTimeout(timeout)
      serviceAvailable = response.ok
    } catch {
      serviceAvailable = false
    }
    const grant = await getAdminFaceGrantStatus(identity.userId, sessionId)
    return NextResponse.json({
      enabled: true,
      enrolled: Boolean(template),
      faceGranted: grant.granted,
      grantExpiresAt: grant.expiresAt,
      serviceAvailable,
      enrolledAt: template?.enrolled_at ?? null,
      updatedAt: template?.updated_at ?? null,
      consentVersion: template?.consent_version ?? null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'UNAUTHENTICATED') {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }
    console.error('Face status lookup failed.')
    return NextResponse.json({ error: 'Unable to load face verification status.' }, { status: 500 })
  }
}
