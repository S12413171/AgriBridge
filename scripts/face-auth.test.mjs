import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { hashAdminAuthorizationToken } from '../src/lib/face-auth/authorization.ts'
import { decryptFaceEmbedding, encryptFaceEmbedding } from '../src/lib/face-auth/encryption.ts'
import { stopMediaTracks } from '../src/lib/face-auth/camera.ts'
import { hasOpenClosedOpenSequence } from '../src/lib/face-auth/liveness.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadRoute(relativePath, aliases) {
  const source = readFileSync(resolve(root, relativePath), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const mockModule = { exports: {} }
  const compiled = new Function('module', 'exports', 'require', output)
  const localRequire = (specifier) => {
    if (Object.hasOwn(aliases, specifier)) return aliases[specifier]
    return require(specifier)
  }
  compiled(mockModule, mockModule.exports, localRequire)
  return mockModule.exports
}

function nextResponse() {
  return {
    NextResponse: {
      json(body, init = {}) {
        return new Response(JSON.stringify(body), {
          status: init.status ?? 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    },
  }
}

function request(body) {
  return { json: async () => body }
}

test('admin authorization hashing is SHA-256 and case-normalized', () => {
  const token = 'ab'.repeat(32)
  const expected = createHash('sha256').update(token).digest('hex')

  assert.equal(hashAdminAuthorizationToken(token), expected)
  assert.equal(hashAdminAuthorizationToken(token.toUpperCase()), expected)
})

test('AES-GCM facial templates decrypt only for the owner and model binding', () => {
  process.env.FACE_AUTH_ENCRYPTION_KEY = '00'.repeat(32)
  const embedding = Array.from({ length: 512 }, (_, index) => index / 512)
  const encrypted = encryptFaceEmbedding(embedding, 'user-1', 'buffalo_l-onnx-v1')

  assert.deepEqual(
    decryptFaceEmbedding(
      encrypted.encryptedTemplate,
      encrypted.encryptionNonce,
      encrypted.encryptionTag,
      'user-1',
      'buffalo_l-onnx-v1',
    ),
    embedding,
  )
  assert.throws(
    () => decryptFaceEmbedding(
      encrypted.encryptedTemplate,
      encrypted.encryptionNonce,
      encrypted.encryptionTag,
      'user-2',
      'buffalo_l-onnx-v1',
    ),
    /authenticate/i,
  )
  assert.throws(
    () => decryptFaceEmbedding(
      encrypted.encryptedTemplate,
      encrypted.encryptionNonce,
      encrypted.encryptionTag,
      'user-1',
      'different-model',
    ),
    /authenticate/i,
  )

  const tampered = Buffer.from(encrypted.encryptedTemplate)
  tampered[0] ^= 1
  assert.throws(
    () => decryptFaceEmbedding(
      tampered,
      encrypted.encryptionNonce,
      encrypted.encryptionTag,
      'user-1',
      'buffalo_l-onnx-v1',
    ),
    /authenticate/i,
  )
})

test('camera cleanup stops every captured media track', () => {
  let stopped = 0
  stopMediaTracks({
    getTracks: () => [{ stop: () => { stopped += 1 } }, { stop: () => { stopped += 1 } }],
  })
  assert.equal(stopped, 2)
  stopMediaTracks(null)
})

test('browser capture aid recognizes only a bilateral open-closed-open sequence', () => {
  const open = { eyeBlinkLeft: 0.2, eyeBlinkRight: 0.25 }
  const closed = { eyeBlinkLeft: 0.7, eyeBlinkRight: 0.65 }

  assert.equal(hasOpenClosedOpenSequence([open, open, open, open]), false)
  assert.equal(hasOpenClosedOpenSequence([open, closed, open]), true)
  assert.equal(hasOpenClosedOpenSequence([
    open,
    { eyeBlinkLeft: 0.7, eyeBlinkRight: 0.2 },
    open,
  ]), false)
})

test('live observation requires an authenticated admin challenge and returns MediaPipe guidance', async () => {
  const observedFrames = Array.from({ length: 16 }, () => ({
    eyeBlinkLeft: 0.2,
    eyeBlinkRight: 0.25,
    faceBox: [0.3, 0.2, 0.7, 0.8],
    brightness: 112,
    sharpness: 35,
  }))
  const calls = []
  const route = loadRoute('src/app/api/face-auth/analyze/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session-hash',
        sessionId: 'session-id',
      }),
      assertFaceVerificationSessionActive: async (...args) => { calls.push(['session', ...args]) },
      validateFaceChallengeForObservation: async (...args) => { calls.push(['challenge', ...args]) },
      consumeFaceObservationBudget: (id) => { calls.push(['budget', id]) },
      analyzeFaceLiveness: async (frames) => {
        assert.equal(frames.length, 16)
        calls.push(['analyze'])
        return { frames: observedFrames }
      },
      readJsonRequest: async (request) => request.json(),
    },
  })

  const response = await route.POST(request({
    challengeId: 'a'.repeat(43),
    frames: Array.from({ length: 16 }, () => 'data:image/jpeg;base64,AA=='),
  }))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).frames, observedFrames)
  assert.deepEqual(calls.map(([name]) => name), ['session', 'challenge', 'budget', 'analyze'])
  assert.deepEqual(calls[0], ['session', 'user-1', 'session-id'])
})

test('live observation exposes temporary face conditions without consuming the challenge', async () => {
  const route = loadRoute('src/app/api/face-auth/analyze/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session-hash',
        sessionId: 'session-id',
      }),
      assertFaceVerificationSessionActive: async () => {},
      validateFaceChallengeForObservation: async () => {},
      consumeFaceObservationBudget: () => {},
      analyzeFaceLiveness: async () => { throw new Error('FACE_CAPTURE_REJECTED:NO_FACE') },
      readJsonRequest: async (request) => request.json(),
    },
  })

  const response = await route.POST(request({
    challengeId: 'a'.repeat(43),
    frames: Array.from({ length: 8 }, () => 'data:image/jpeg;base64,AA=='),
  }))
  assert.equal(response.status, 422)
  assert.equal((await response.json()).detail, 'NO_FACE')
})

test('expired live observations do not spend a request budget or reach MediaPipe', async () => {
  let budgetCalls = 0
  let analysisCalls = 0
  const route = loadRoute('src/app/api/face-auth/analyze/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session-hash',
        sessionId: 'session-id',
      }),
      assertFaceVerificationSessionActive: async () => {},
      validateFaceChallengeForObservation: async () => { throw new Error('INVALID_CHALLENGE') },
      consumeFaceObservationBudget: async () => { budgetCalls += 1 },
      analyzeFaceLiveness: async () => { analysisCalls += 1; return { frames: [] } },
      readJsonRequest: async (request) => request.json(),
    },
  })

  const response = await route.POST(request({
    challengeId: 'a'.repeat(43),
    frames: Array.from({ length: 8 }, () => 'data:image/jpeg;base64,AA=='),
  }))
  assert.equal(response.status, 403)
  assert.equal(budgetCalls, 0)
  assert.equal(analysisCalls, 0)
})

test('public enrollment challenge issuance is retired', async () => {
  let authCalls = 0
  const route = loadRoute('src/app/api/face-auth/challenge/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => { authCalls += 1 },
      getFaceTemplate: async () => null,
      createFaceChallenge: async () => {},
    },
  })
  const response = await route.POST(request({ purpose: 'enroll', authorizationToken: 'a'.repeat(64) }))
  assert.equal(response.status, 400)
  assert.equal(authCalls, 0)
})

test('verification challenge issuance surfaces rate limits without returning a challenge', async () => {
  const route = loadRoute('src/app/api/face-auth/challenge/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session',
      }),
      getFaceTemplate: async () => ({ user_id: 'user-1' }),
      createFaceChallenge: async () => { throw new Error('RATE_LIMITED') },
    },
  })
  const response = await route.POST(request({ purpose: 'verify' }))
  assert.equal(response.status, 429)
})

test('public facial enrollment route is retired without processing biometrics', async () => {
  const route = loadRoute('src/app/api/face-auth/enroll/route.ts', {
    ...nextResponse(),
  })
  const response = await route.POST(request({
    challengeId: 'a'.repeat(43),
    consent: false,
    instructions: ['center', 'turn_left', 'turn_right'],
    frames: ['one', 'two', 'three'],
  }))
  assert.equal(response.status, 404)
})

test('status remains usable when the facial service is unavailable', async () => {
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('offline') }
  try {
    const route = loadRoute('src/app/api/face-auth/status/route.ts', {
      ...nextResponse(),
      '@/lib/face-auth/config': {
        faceAuthEnabled: () => true,
        getFaceServiceConfig: () => ({ serviceUrl: 'http://127.0.0.1:8005', serviceToken: 'test-token' }),
      },
      '@/lib/face-auth/server': {
        requireAuthenticatedSession: async () => ({
          identity: { userId: 'user-1', role: 'admin' },
          fingerprint: 'session',
          sessionId: 'session-id',
        }),
        getFaceTemplate: async () => null,
        getAdminFaceGrantStatus: async () => ({ granted: false, expiresAt: null }),
      },
    })

    const response = await route.GET()
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      enabled: true,
      enrolled: false,
      faceGranted: false,
      grantExpiresAt: null,
      serviceAvailable: false,
      enrolledAt: null,
      updatedAt: null,
      consentVersion: null,
    })
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('migration denies client access and constrains encrypted template metadata', () => {
  const migration = readFileSync(resolve(root, 'supabase/migrations/027_experimental_face_verification.sql'), 'utf8')
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/)
  assert.match(migration, /REVOKE ALL ON TABLE public\.face_verification_templates FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /OCTET_LENGTH\(encryption_nonce\) = 12/)
  assert.match(migration, /OCTET_LENGTH\(encryption_tag\) = 16/)
  assert.match(migration, /challenge_hash TEXT NOT NULL UNIQUE/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.issue_face_verification_challenge/)
  assert.match(migration, /FOR UPDATE/)
  assert.match(migration, /FACE_CHALLENGE_RATE_LIMITED/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.consume_face_verification_challenge/)
  assert.match(migration, /AND challenge\.consumed_at IS NULL/)
})

test('admin face verification uses session-bound grants and protected invitations', () => {
  const migration = readFileSync(resolve(root, 'supabase/migrations/028_mandatory_admin_face_authorization.sql'), 'utf8')
  assert.match(migration, /CREATE TABLE public\.admin_authorizations/)
  assert.match(migration, /CREATE TABLE public\.admin_face_authentication_grants/)
  assert.match(migration, /auth\.jwt\(\)->>'session_id'/)
  assert.match(migration, /reserve_admin_registration_authorization/)
  assert.match(migration, /complete_admin_face_enrollment/)
  assert.match(migration, /FOR UPDATE/)
  assert.match(migration, /REVOKE ALL ON TABLE public\.admin_authorizations FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.admin_set_verification_legacy/)
  assert.match(migration, /FACE_AUTH_REQUIRED/)
})

test('live observation budget is bounded and rate-limited per challenge in the database', () => {
  const migration = readFileSync(
    resolve(root, 'supabase/migrations/030_face_verification_observation_budget.sql'),
    'utf8',
  )
  assert.match(migration, /observation_requests BETWEEN 0 AND 120/)
  assert.match(migration, /INTERVAL '900 milliseconds'/)
  assert.match(migration, /p_now \+ INTERVAL '10 minutes'/)
  assert.match(migration, /FACE_PENDING_SESSION_EXPIRED/)
  assert.match(migration, /CREATE TABLE public\.admin_face_verification_sessions/)
  assert.match(migration, /ON CONFLICT \(session_hash\) DO NOTHING/)
  assert.match(migration, /DELETE FROM public\.admin_face_verification_sessions/)
  assert.match(migration, /challenge\.session_hash = p_session_hash/)
  assert.match(migration, /challenge\.consumed_at IS NULL/)
  assert.match(migration, /challenge\.expires_at > p_now/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.consume_face_verification_observation_budget/)
})

test('successful admin verification grants the JWT session rather than a token hash', async () => {
  let grantedUserId = null
  let grantedSessionId = null
  const route = loadRoute('src/app/api/face-auth/verify/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': {
      FACE_MODEL_VERSION: 'buffalo_l-onnx-v1',
      faceAuthEnabled: () => true,
    },
    '@/lib/face-auth/encryption': {
      decryptFaceEmbedding: () => Array.from({ length: 512 }, () => 0),
    },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session-hash',
        sessionId: 'session-id',
      }),
      assertFaceVerificationSessionActive: async () => {},
      consumeFaceChallenge: async () => ({
        instructions: ['center', 'turn_left', 'turn_right'],
      }),
      getFaceTemplate: async () => ({
        encrypted_template: '\\x00',
        encryption_nonce: '\\x00',
        encryption_tag: '\\x00',
        model_version: 'buffalo_l-onnx-v1',
      }),
      callFaceService: async () => ({ matched: true, model_version: 'buffalo_l-onnx-v1' }),
      updateFaceVerificationTimestamp: async () => {},
      grantAdminFaceAuthentication: async (userId, sessionId) => {
        grantedUserId = userId
        grantedSessionId = sessionId
      },
      readJsonRequest: async (request) => request.json(),
    },
  })

  const response = await route.POST(request({
    challengeId: 'a'.repeat(43),
    frames: Array.from({ length: 8 }, (_, index) => `frame-${index}`),
  }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { matched: true })
  assert.equal(grantedUserId, 'user-1')
  assert.equal(grantedSessionId, 'session-id')
})

test('a different facial identity never receives an admin session grant', async () => {
  let grants = 0
  const route = loadRoute('src/app/api/face-auth/verify/route.ts', {
    ...nextResponse(),
    '@/lib/face-auth/config': {
      FACE_MODEL_VERSION: 'buffalo_l-onnx-v1',
      faceAuthEnabled: () => true,
    },
    '@/lib/face-auth/encryption': {
      decryptFaceEmbedding: () => Array.from({ length: 512 }, () => 0),
    },
    '@/lib/face-auth/server': {
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session-hash',
        sessionId: 'session-id',
      }),
      assertFaceVerificationSessionActive: async () => {},
      consumeFaceChallenge: async () => ({ id: 'challenge-id' }),
      getFaceTemplate: async () => ({
        encrypted_template: '\\x00',
        encryption_nonce: '\\x00',
        encryption_tag: '\\x00',
        model_version: 'buffalo_l-onnx-v1',
      }),
      callFaceService: async () => ({ matched: false, model_version: 'buffalo_l-onnx-v1' }),
      updateFaceVerificationTimestamp: async () => {},
      grantAdminFaceAuthentication: async () => { grants += 1 },
      readJsonRequest: async (request) => request.json(),
    },
  })

  const response = await route.POST(request({
    challengeId: 'a'.repeat(43),
    frames: Array.from({ length: 8 }, (_, index) => `frame-${index}`),
  }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { matched: false })
  assert.equal(grants, 0)
})
