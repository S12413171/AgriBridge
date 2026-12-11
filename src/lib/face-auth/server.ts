import 'server-only'

import { createHash, randomBytes } from 'node:crypto'
import { hashAdminAuthorizationToken } from '@/lib/face-auth/authorization'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import {
  FACE_CHALLENGE_TTL_MS,
  FACE_CHALLENGE_WINDOW_MS,
  faceAuthEnabled,
  getFaceServiceConfig,
} from '@/lib/face-auth/config'
import type { FaceChallenge, FaceChallengePurpose, FaceTemplateRecord } from '@/lib/face-auth/types'

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function toBase64Url(value: Buffer) {
  return value.toString('base64url')
}

function decodeDataUrl(value: unknown) {
  if (typeof value !== 'string') throw new Error('A valid JPEG frame is required.')
  const match = /^data:image\/(?:jpeg|jpg);base64,(.+)$/i.exec(value)
  if (!match) throw new Error('Face captures must be JPEG images.')
  const payload = Buffer.from(match[1], 'base64')
  if (payload.length === 0 || payload.length > 4 * 1024 * 1024) {
    throw new Error('A face capture exceeds the allowed size.')
  }

  return payload
}

function decodeSessionId(accessToken: string) {
  const parts = accessToken.split('.')
  if (parts.length !== 3) throw new Error('Invalid authenticated session.')
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      session_id?: unknown
    }
    if (typeof payload.session_id !== 'string' || !payload.session_id.trim()) {
      throw new Error('Invalid authenticated session.')
    }
    return payload.session_id
  } catch {
    throw new Error('Invalid authenticated session.')
  }
}

export async function readJsonRequest(request: Request, maxBytes: number) {
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new Error('REQUEST_TOO_LARGE')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('INVALID_JSON')
  }
}

async function sessionFingerprint() {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session?.access_token) {
    throw new Error('An authenticated session is required.')
  }
  return hash(data.session.access_token)
}

export async function requireAuthenticatedSession() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) throw new Error('UNAUTHENTICATED')
  const fingerprint = await sessionFingerprint()
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session?.access_token) {
    throw new Error('An authenticated session is required.')
  }
  return {
    identity,
    fingerprint,
    sessionId: decodeSessionId(data.session.access_token),
  }
}

export async function requireRecentReauthentication(password: unknown) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    throw new Error('REAUTHENTICATION_REQUIRED')
  }
  const identity = await getAuthenticatedIdentity()
  if (!identity) throw new Error('UNAUTHENTICATED')
  const supabase = await createClient()
  const { data, error } = await supabase.auth.signInWithPassword({
    email: identity.email,
    password,
  })
  if (error || data.user?.id !== identity.userId) {
    throw new Error('REAUTHENTICATION_FAILED')
  }
  return identity
}

export async function createFaceChallenge(
  userId: string,
  fingerprint: string,
  purpose: FaceChallengePurpose,
  sessionId: string,
): Promise<FaceChallenge> {
  await assertFaceVerificationSessionActive(userId, sessionId)
  const admin = getSupabaseAdmin()
  const windowStart = new Date(Date.now() - FACE_CHALLENGE_WINDOW_MS).toISOString()
  const rawChallenge = toBase64Url(randomBytes(32))
  const instructions: FaceChallenge['instructions'] = ['center', 'turn_left', 'turn_right']
  const expiresAt = new Date(Date.now() + FACE_CHALLENGE_TTL_MS).toISOString()
  const { error } = await admin.rpc('issue_face_verification_challenge', {
    p_user_id: userId,
    p_purpose: purpose,
    p_challenge_hash: hash(rawChallenge),
    p_session_hash: fingerprint,
    p_instructions: instructions,
    p_expires_at: expiresAt,
    p_window_start: windowStart,
  })
  if (error) {
    if (error.message?.includes('FACE_CHALLENGE_RATE_LIMITED')) throw new Error('RATE_LIMITED')
    throw new Error('Unable to issue a facial challenge.')
  }
  return {
    id: rawChallenge,
    purpose,
    instructions,
    expiresAt,
  }
}

export async function assertFaceVerificationSessionActive(userId: string, sessionId: string) {
  const { data, error } = await getSupabaseAdmin().rpc('ensure_admin_face_verification_session', {
    p_user_id: userId,
    p_session_hash: hash(sessionId),
    p_now: new Date().toISOString(),
  })
  if (error) {
    if (error.message?.includes('FACE_PENDING_SESSION_EXPIRED')) {
      throw new Error('FACE_PENDING_SESSION_EXPIRED')
    }
    if (error.message?.includes('FACE_PENDING_SESSION_INVALID')) {
      throw new Error('FACE_PENDING_SESSION_INVALID')
    }
    throw new Error('FACE_SESSION_CHECK_UNAVAILABLE')
  }
  if (typeof data !== 'string' || !Number.isFinite(Date.parse(data))) {
    throw new Error('FACE_SESSION_CHECK_UNAVAILABLE')
  }
  if (Date.parse(data) <= Date.now()) throw new Error('FACE_PENDING_SESSION_EXPIRED')
}

export async function clearFaceVerificationSession(userId: string, sessionId: string) {
  const { error } = await getSupabaseAdmin().rpc('end_admin_face_verification_session', {
    p_user_id: userId,
    p_session_hash: hash(sessionId),
  })
  if (error) throw new Error('Unable to clear pending face verification state.')
}

export async function consumeFaceChallenge(
  challengeId: unknown,
  userId: string,
  fingerprint: string,
  purpose: FaceChallengePurpose,
) {
  if (typeof challengeId !== 'string' || challengeId.length < 32 || challengeId.length > 64) {
    throw new Error('INVALID_CHALLENGE')
  }
  const admin = getSupabaseAdmin()
  const now = new Date().toISOString()
  const { data, error } = await admin.rpc('consume_face_verification_challenge', {
    p_challenge_hash: hash(challengeId),
    p_user_id: userId,
    p_session_hash: fingerprint,
    p_purpose: purpose,
    p_now: now,
  })
  if (error) throw new Error('Unable to validate the facial challenge.')
  const consumed = Array.isArray(data) ? data[0] : null
  if (!consumed) throw new Error('INVALID_CHALLENGE')
  return { id: consumed.id as string }
}

export async function validateFaceChallengeForObservation(
  challengeId: unknown,
  userId: string,
  fingerprint: string,
) {
  if (typeof challengeId !== 'string' || challengeId.length < 32 || challengeId.length > 64) {
    throw new Error('INVALID_CHALLENGE')
  }
  const { data, error } = await getSupabaseAdmin()
    .from('face_verification_challenges')
    .select('id')
    .eq('challenge_hash', hash(challengeId))
    .eq('user_id', userId)
    .eq('session_hash', fingerprint)
    .eq('purpose', 'verify')
    .is('consumed_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error) throw new Error('FACE_CHALLENGE_CHECK_UNAVAILABLE')
  if (!data) throw new Error('INVALID_CHALLENGE')
}

export async function consumeFaceObservationBudget(
  challengeId: string,
  userId: string,
  fingerprint: string,
) {
  const { data, error } = await getSupabaseAdmin().rpc('consume_face_verification_observation_budget', {
    p_challenge_hash: hash(challengeId),
    p_user_id: userId,
    p_session_hash: fingerprint,
    p_now: new Date().toISOString(),
  })
  if (error) throw new Error('FACE_CHALLENGE_CHECK_UNAVAILABLE')
  if (data !== true) throw new Error('FACE_OBSERVATION_RATE_LIMITED')
}

export async function getFaceTemplate(userId: string): Promise<FaceTemplateRecord | null> {
  const { data, error } = await getSupabaseAdmin()
    .from('face_verification_templates')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error('Unable to load facial enrollment state.')
  return data as FaceTemplateRecord | null
}

export async function validateAdminEnrollmentAuthorization(
  authorizationToken: unknown,
  userId: string,
) {
  if (typeof authorizationToken !== 'string' || !/^[a-f0-9]{64}$/i.test(authorizationToken)) {
    throw new Error('INVALID_ADMIN_AUTHORIZATION')
  }
  const tokenHash = hashAdminAuthorizationToken(authorizationToken)
  const now = new Date().toISOString()
  const admin = getSupabaseAdmin()
  const { data, error } = await admin.rpc('validate_admin_face_authorization', {
    p_token_hash: tokenHash,
    p_user_id: userId,
    p_now: now,
  })
  if (error) {
    if (error.message.includes('INVALID_ADMIN_AUTHORIZATION')) {
      const reason = await diagnoseAdminAuthorization(tokenHash, userId, now)
      console.warn('Admin facial authorization rejected.', { reason })
      throw new Error('INVALID_ADMIN_AUTHORIZATION')
    }
    console.error('Admin facial authorization check failed.', {
      reason: error.code === '42501' ? 'rpc_permission_denied' : 'rpc_failed',
      code: error.code || 'unknown',
    })
    throw new Error('ADMIN_AUTHORIZATION_CHECK_UNAVAILABLE')
  }
  if (typeof data !== 'string') {
    console.error('Admin facial authorization check failed.', { reason: 'unexpected_rpc_result' })
    throw new Error('ADMIN_AUTHORIZATION_CHECK_UNAVAILABLE')
  }
  if (!['registration', 'initial_enrollment', 'template_replacement'].includes(data)) {
    console.error('Admin facial authorization check failed.', { reason: 'unexpected_authorization_kind' })
    throw new Error('ADMIN_AUTHORIZATION_CHECK_UNAVAILABLE')
  }
  return data as 'registration' | 'initial_enrollment' | 'template_replacement'
}

async function diagnoseAdminAuthorization(tokenHash: string, userId: string, now: string) {
  const { data, error } = await getSupabaseAdmin()
    .from('admin_authorizations')
    .select('kind,target_user_id,claimed_user_id,expires_at,consumed_at,revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle()
  if (error) return 'authorization_state_lookup_failed'
  if (!data) return 'token_not_found'
  if (Date.parse(data.expires_at) <= Date.parse(now)) return 'token_expired'
  if (data.consumed_at) return 'token_already_consumed'
  if (data.revoked_at) return 'token_revoked'
  if (data.kind === 'registration' && data.claimed_user_id !== userId) {
    return 'registration_claim_mismatch'
  }
  if (data.kind !== 'registration' && data.target_user_id !== userId) {
    return 'target_user_mismatch'
  }
  return 'database_validation_rejected'
}

export async function completeAdminEnrollment(
  authorizationToken: string,
  userId: string,
) {
  const tokenHash = hashAdminAuthorizationToken(authorizationToken)
  const now = new Date().toISOString()
  const { error } = await getSupabaseAdmin().rpc('complete_admin_face_enrollment', {
    p_token_hash: tokenHash,
    p_user_id: userId,
    p_now: now,
  })
  if (error) {
    if (error.message.includes('INVALID_ADMIN_AUTHORIZATION')) {
      const reason = await diagnoseAdminAuthorization(tokenHash, userId, now)
      console.warn('Admin facial authorization completion rejected.', { reason })
      throw new Error('INVALID_ADMIN_AUTHORIZATION')
    }
    if (error.message.includes('ADMIN_ENROLLMENT_INCOMPLETE')) {
      throw new Error('ADMIN_ENROLLMENT_INCOMPLETE')
    }
    console.error('Admin facial authorization completion failed.', {
      reason: error.code === '42501' ? 'rpc_permission_denied' : 'rpc_failed',
      code: error.code || 'unknown',
    })
    throw new Error('ADMIN_AUTHORIZATION_CHECK_UNAVAILABLE')
  }
}

export async function requireAdminFaceGrant() {
  if (!faceAuthEnabled()) throw new Error('FACE_AUTH_MISCONFIGURED')
  const session = await requireAuthenticatedSession()
  if (session.identity.role !== 'admin') throw new Error('ADMIN_ROLE_REQUIRED')
  const { error } = await getSupabaseAdmin().rpc('require_admin_face_grant', {
    p_user_id: session.identity.userId,
    p_session_id: session.sessionId,
    p_now: new Date().toISOString(),
  })
  if (error) {
    if (error.message.includes('FACE_AUTH_REQUIRED')) throw new Error('FACE_AUTH_REQUIRED')
    throw new Error('Unable to validate facial authentication.')
  }
  return session
}

export async function getAdminFaceAuthorization() {
  try {
    const session = await requireAdminFaceGrant()
    return { identity: session.identity, error: null as null, status: 200 }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'UNAUTHENTICATED') {
      return { identity: null, error: 'Authentication required.', status: 401 }
    }
    if (message === 'ADMIN_ROLE_REQUIRED') {
      return { identity: null, error: 'Administrator access is required.', status: 403 }
    }
    if (message === 'FACE_AUTH_REQUIRED') {
      return {
        identity: null,
        error: 'Mandatory facial authentication is required for this session.',
        status: 403,
      }
    }
    return {
      identity: null,
      error: 'Mandatory facial authentication is temporarily unavailable.',
      status: 503,
    }
  }
}

export async function grantAdminFaceAuthentication(userId: string, sessionId: string) {
  const { error } = await getSupabaseAdmin().rpc('grant_admin_face_authentication', {
    p_user_id: userId,
    p_session_id: sessionId,
    p_now: new Date().toISOString(),
  })
  if (error) throw new Error('Unable to grant facial authentication.')
}

export async function revokeAdminFaceAuthentication(
  userId: string,
  sessionId: string | null,
  reason: string,
) {
  const { error } = await getSupabaseAdmin().rpc('revoke_admin_face_authentication', {
    p_user_id: userId,
    p_session_id: sessionId,
    p_reason: reason,
    p_now: new Date().toISOString(),
  })
  if (error) throw new Error('Unable to revoke facial authentication.')
}

export async function getAdminFaceGrantStatus(userId: string, sessionId: string) {
  const { data, error } = await getSupabaseAdmin()
    .from('admin_face_authentication_grants')
    .select('expires_at')
    .eq('user_id', userId)
    .eq('session_id', sessionId)
    .is('revoked_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error) throw new Error('Unable to validate facial authentication.')
  return data ? { granted: true, expiresAt: data.expires_at as string } : { granted: false, expiresAt: null }
}

export async function saveFaceTemplate(
  userId: string,
  values: {
    encryptedTemplate: Buffer
    encryptionNonce: Buffer
    encryptionTag: Buffer
    encryptionKeyVersion: string
    modelVersion: string
    consentVersion: string
    consentedAt: string
  },
) {
  const { error } = await getSupabaseAdmin()
    .from('face_verification_templates')
    .upsert({
      user_id: userId,
      encrypted_template: `\\x${values.encryptedTemplate.toString('hex')}`,
      encryption_nonce: `\\x${values.encryptionNonce.toString('hex')}`,
      encryption_tag: `\\x${values.encryptionTag.toString('hex')}`,
      encryption_key_version: values.encryptionKeyVersion,
      model_version: values.modelVersion,
      consent_version: values.consentVersion,
      consented_at: values.consentedAt,
      enrolled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      last_verified_at: null,
    }, { onConflict: 'user_id' })
  if (error) throw new Error('Unable to save the encrypted facial template.')
}

export async function deleteFaceTemplate(userId: string) {
  const { error } = await getSupabaseAdmin()
    .from('face_verification_templates')
    .delete()
    .eq('user_id', userId)
  if (error) throw new Error('Unable to remove the facial template.')
}

export async function updateFaceVerificationTimestamp(userId: string) {
  const { error } = await getSupabaseAdmin()
    .from('face_verification_templates')
    .update({ last_verified_at: new Date().toISOString() })
    .eq('user_id', userId)
  if (error) throw new Error('Unable to record facial verification.')
}

export async function assertFaceServiceAvailable() {
  const { serviceUrl, serviceToken } = getFaceServiceConfig()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 2_000)
  try {
    const response = await fetch(`${serviceUrl}/health`, {
      headers: { Authorization: `Bearer ${serviceToken}` },
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error('FACE_SERVICE_UNAVAILABLE')
  } catch {
    throw new Error('FACE_SERVICE_UNAVAILABLE')
  } finally {
    clearTimeout(timeout)
  }
}

export async function callFaceService(
  endpoint: 'enroll' | 'verify',
  frames: unknown,
  instructions: readonly string[],
  template?: number[],
) {
  if (
    !Array.isArray(frames)
    || (endpoint === 'verify' ? frames.length < 8 || frames.length > 16 : frames.length !== 3)
  ) {
    throw new Error(endpoint === 'verify'
      ? 'A sequence of 8 to 16 face frames is required.'
      : 'Exactly three face captures are required.')
  }

  const payload = new FormData()
  if (endpoint === 'enroll') payload.set('sequence', instructions.join(','))
  if (template) payload.set('template', template.join(','))
  frames.forEach((frame, index) => {
    payload.append('frames', new Blob([decodeDataUrl(frame)], { type: 'image/jpeg' }), `frame-${index}.jpg`)
  })

  const { serviceUrl, serviceToken } = getFaceServiceConfig()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 45_000)
  try {
    const response = await fetch(`${serviceUrl}/${endpoint}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${serviceToken}` },
      body: payload,
      cache: 'no-store',
      signal: controller.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      if (response.status === 400) {
        const detail = typeof data.detail === 'string' ? data.detail : 'Face capture rejected'
        throw new Error(`FACE_CAPTURE_REJECTED:${detail}`)
      }
      throw new Error('FACE_SERVICE_UNAVAILABLE')
    }
    return data as {
      embedding?: unknown
      matched?: unknown
      model_version?: unknown
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('FACE_CAPTURE_REJECTED')) throw error
    throw new Error('FACE_SERVICE_UNAVAILABLE')
  } finally {
    clearTimeout(timeout)
  }
}

export async function analyzeFaceLiveness(frames: unknown) {
  if (!Array.isArray(frames) || frames.length < 8 || frames.length > 16) {
    throw new Error('A sequence of 8 to 16 face frames is required.')
  }

  const payload = new FormData()
  frames.forEach((frame, index) => {
    payload.append('frames', new Blob([decodeDataUrl(frame)], { type: 'image/jpeg' }), `frame-${index}.jpg`)
  })

  const { serviceToken } = getFaceServiceConfig()
  const serviceUrl = (process.env.FACE_LIVENESS_SERVICE_URL || 'http://127.0.0.1:8006').replace(/\/+$/, '')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await fetch(`${serviceUrl}/analyze`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.FACE_LIVENESS_SERVICE_TOKEN || serviceToken}` },
      body: payload,
      cache: 'no-store',
      signal: controller.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      if (response.status === 400) {
        const detail = typeof data.detail === 'string' ? data.detail : 'Face capture rejected'
        throw new Error(`FACE_CAPTURE_REJECTED:${detail}`)
      }
      if (response.status === 429) throw new Error('FACE_OBSERVATION_RATE_LIMITED')
      throw new Error('FACE_SERVICE_UNAVAILABLE')
    }

    if (
      !Array.isArray(data.frames)
      || data.frames.length !== frames.length
      || !data.frames.every((item: unknown) => {
        if (typeof item !== 'object' || item === null) return false
        const observation = item as Record<string, unknown>
        return (
          typeof observation.eyeBlinkLeft === 'number'
          && observation.eyeBlinkLeft >= 0
          && observation.eyeBlinkLeft <= 1
          && typeof observation.eyeBlinkRight === 'number'
          && observation.eyeBlinkRight >= 0
          && observation.eyeBlinkRight <= 1
          && Array.isArray(observation.faceBox)
          && observation.faceBox.length === 4
          && observation.faceBox.every((value) => (
            typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
          ))
          && typeof observation.brightness === 'number'
          && observation.brightness >= 0
          && observation.brightness <= 255
          && typeof observation.sharpness === 'number'
          && observation.sharpness >= 0
        )
      })
    ) {
      throw new Error('FACE_SERVICE_INVALID_RESPONSE')
    }
    return data as {
      frames: Array<{
        eyeBlinkLeft: number
        eyeBlinkRight: number
        faceBox: [number, number, number, number]
        brightness: number
        sharpness: number
      }>
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('FACE_CAPTURE_REJECTED')) throw error
    if (error instanceof Error && error.message === 'FACE_OBSERVATION_RATE_LIMITED') throw error
    throw new Error('FACE_SERVICE_UNAVAILABLE')
  } finally {
    clearTimeout(timeout)
  }
}

export function validateEmbedding(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== 512) {
    throw new Error('Face service returned an invalid embedding.')
  }
  const embedding = value.map(Number)
  if (!embedding.every(Number.isFinite)) {
    throw new Error('Face service returned an invalid embedding.')
  }
  return embedding
}
