import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadLoginRoute(authResult, profileResult, faceServerOverrides = {}) {
  const filename = resolve(root, 'src/app/api/auth/login/route.ts')
  const source = readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  let profileLookups = 0
  let signOutCalls = 0
  const query = {
    from(table) {
      assert.equal(table, 'users')
      return this
    },
    select(columns) {
      assert.equal(columns, 'role, is_verified')
      return this
    },
    eq(column, userId) {
      assert.equal(column, 'id')
      assert.equal(userId, 'user-1')
      return this
    },
    async single() {
      profileLookups += 1
      return profileResult
    },
  }
  const aliases = {
    'next/server': {
      NextResponse: {
        json(body, init = {}) {
          return new Response(JSON.stringify(body), {
            status: init.status ?? 200,
            headers: { 'content-type': 'application/json' },
          })
        },
      },
    },
    '@/lib/supabase/admin': { getSupabaseAdmin: () => ({ from: (...args) => query.from(...args) }) },
    '@/lib/supabase/server': {
      createClient: async () => ({
        auth: {
          signInWithPassword: async () => authResult,
          signOut: async () => { signOutCalls += 1; return { error: null } },
        },
      }),
    },
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      assertFaceServiceAvailable: async () => {},
      createFaceChallenge: async () => ({ id: 'challenge', purpose: 'verify' }),
      getFaceTemplate: async () => ({ id: 'template' }),
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'farmer' },
        fingerprint: 'session-hash',
      }),
      ...faceServerOverrides,
    },
  }

  const mockModule = { exports: {} }
  const compiled = new Function('module', 'exports', 'require', output)
  const localRequire = (specifier) => {
    if (Object.hasOwn(aliases, specifier)) return aliases[specifier]
    return require(specifier)
  }
  compiled(mockModule, mockModule.exports, localRequire)
  return {
    route: mockModule.exports,
    getProfileLookups: () => profileLookups,
    getSignOutCalls: () => signOutCalls,
  }
}

function loadRegisterRoute({ existingProfile = null, reservationError = null } = {}) {
  const filename = resolve(root, 'src/app/api/auth/register/route.ts')
  const source = readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  let signUpCalls = 0
  let reservationCalls = 0
  const profileQuery = {
    select() { return this },
    eq() { return this },
    async maybeSingle() { return { data: existingProfile, error: null } },
  }
  const admin = {
    from(table) {
      assert.equal(table, 'users')
      return profileQuery
    },
    async rpc(name) {
      assert.equal(name, 'reserve_admin_registration_authorization')
      reservationCalls += 1
      return { data: null, error: reservationError }
    },
  }
  const aliases = {
    'next/server': {
      NextResponse: {
        json(body, init = {}) {
          return new Response(JSON.stringify(body), {
            status: init.status ?? 200,
            headers: { 'content-type': 'application/json' },
          })
        },
      },
    },
    '@/lib/face-auth/authorization': {
      hashAdminAuthorizationToken: (token) => createHash('sha256').update(token.toLowerCase()).digest('hex'),
    },
    '@/lib/face-auth/config': { faceAuthEnabled: () => true },
    '@/lib/face-auth/server': {
      assertFaceServiceAvailable: async () => {},
      createFaceChallenge: async () => ({ id: 'challenge' }),
      requireAuthenticatedSession: async () => ({
        identity: { userId: 'user-1', role: 'admin' },
        fingerprint: 'session-hash',
      }),
    },
    '@/lib/supabase/admin': { getSupabaseAdmin: () => admin },
    '@/lib/supabase/server': {
      createClient: async () => ({
        auth: {
          signUp: async () => {
            signUpCalls += 1
            return { data: { user: { id: 'user-1' } }, error: null }
          },
          signInWithPassword: async () => ({
            data: {
              user: { id: 'user-1' },
              session: { access_token: 'access', refresh_token: 'refresh' },
            },
            error: null,
          }),
        },
      }),
    },
  }
  const mockModule = { exports: {} }
  const compiled = new Function('module', 'exports', 'require', output)
  const localRequire = (specifier) => {
    if (Object.hasOwn(aliases, specifier)) return aliases[specifier]
    return require(specifier)
  }
  compiled(mockModule, mockModule.exports, localRequire)
  return {
    route: mockModule.exports,
    getSignUpCalls: () => signUpCalls,
    getReservationCalls: () => reservationCalls,
  }
}

function request(body) {
  return { json: async () => body }
}

function loadRegisterSchema() {
  const filename = resolve(root, 'src/lib/validation/auth.ts')
  const source = readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const mockModule = { exports: {} }
  new Function('module', 'exports', 'require', output)(mockModule, mockModule.exports, require)
  return mockModule.exports.registerSchema
}

test('public registration accepts only farmer and buyer roles', () => {
  const schema = loadRegisterSchema()
  const base = { email: 'farmer@example.test', password: 'valid-test-password' }

  assert.equal(schema.safeParse(base).error.issues[0].message, 'Please select a role')
  assert.equal(schema.safeParse({ ...base, role: 'admin' }).success, false)
  assert.equal(schema.safeParse({ ...base, role: 'farmer' }).success, true)
  assert.equal(schema.safeParse({ ...base, role: 'buyer' }).success, true)
})

test('valid sign-in uses the server client and returns the verified application role', async () => {
  const { route, getProfileLookups } = loadLoginRoute(
    { data: { user: { id: 'user-1', email: 'farmer@example.test' }, session: { access_token: 'test-token' } }, error: null },
    { data: { role: 'farmer', is_verified: true }, error: null },
  )

  const response = await route.POST(request({ email: 'farmer@example.test', password: 'valid-test-password' }))

  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).user, {
    id: 'user-1',
    email: 'farmer@example.test',
    role: 'farmer',
    is_verified: true,
  })

  test('admin sign-in stops after credentials and requires facial authentication', async () => {
    const { route } = loadLoginRoute(
      { data: { user: { id: 'user-1', email: 'admin@example.test' }, session: { access_token: 'test-token' } }, error: null },
      { data: { role: 'admin', is_verified: true }, error: null },
      {
        assertFaceServiceAvailable: async () => {
          throw new Error('A transient health-check failure must not block challenge issuance')
        },
        requireAuthenticatedSession: async () => ({
          identity: { userId: 'user-1', role: 'admin' },
          fingerprint: 'session-hash',
        }),
        createFaceChallenge: async () => ({
          id: 'challenge',
          purpose: 'verify',
          instructions: ['center', 'turn_left', 'turn_right'],
          expiresAt: '2030-01-01T00:00:00.000Z',
        }),
      },
    )

    const response = await route.POST(request({ email: 'admin@example.test', password: 'valid-test-password' }))
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(body.faceRequired, true)
    assert.equal(body.challenge.purpose, 'verify')
  })
  assert.equal(getProfileLookups(), 1)
})

test('admin without a facial template is signed out and cannot establish a password-only session', async () => {
  const { route, getSignOutCalls } = loadLoginRoute(
    { data: { user: { id: 'user-1', email: 'admin@example.test' }, session: { access_token: 'test-token' } }, error: null },
    { data: { role: 'admin', is_verified: true }, error: null },
    {
      getFaceTemplate: async () => null,
      createFaceChallenge: async () => {
        assert.fail('A challenge must not be issued without an enrolled template')
      },
    },
  )

  const response = await route.POST(request({ email: 'admin@example.test', password: 'valid-test-password' }))

  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /Private owner enrollment/)
  assert.equal(getSignOutCalls(), 1)
})

test('unverified admin credentials do not open public enrollment', async () => {
  const { route, getSignOutCalls } = loadLoginRoute(
    { data: { user: { id: 'user-1', email: 'admin@example.test' }, session: { access_token: 'test-token' } }, error: null },
    { data: { role: 'admin', is_verified: false }, error: null },
    {
      getFaceTemplate: async () => {
        assert.fail('Unverified admin accounts must not query or enroll a template through login')
      },
    },
  )

  const response = await route.POST(request({ email: 'admin@example.test', password: 'valid-test-password' }))

  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /Private owner enrollment/)
  assert.equal(getSignOutCalls(), 1)
})

test('invalid credentials return 401 without reading a user profile', async () => {
  const { route, getProfileLookups } = loadLoginRoute(
    { data: { user: null, session: null }, error: { code: 'invalid_credentials', status: 400 } },
    { data: null, error: null },
  )

  const response = await route.POST(request({ email: 'buyer@example.test', password: 'wrong-password' }))

  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: 'Invalid credentials' })
  assert.equal(getProfileLookups(), 0)
})

test('sign-in rate limiting is surfaced as HTTP 429', async () => {
  const { route } = loadLoginRoute(
    { data: { user: null, session: null }, error: { code: 'over_request_rate_limit', status: 429 } },
    { data: null, error: null },
  )

  const response = await route.POST(request({ email: 'buyer@example.test', password: 'test-password' }))

  assert.equal(response.status, 429)
})

test('missing credentials are rejected before authentication', async () => {
  const { route, getProfileLookups } = loadLoginRoute(
    { data: { user: null, session: null }, error: null },
    { data: null, error: null },
  )

  const response = await route.POST(request({ email: '', password: '' }))

  assert.equal(response.status, 400)
  assert.equal(getProfileLookups(), 0)
})

test('farmer registration keeps its existing sign-up flow', async () => {
  const { route, getSignUpCalls } = loadRegisterRoute()
  const response = await route.POST(request({
    email: 'farmer@example.test',
    password: 'valid-test-password',
    role: 'farmer',
  }))
  assert.equal(response.status, 201)
  assert.equal(getSignUpCalls(), 1)
})

test('buyer registration keeps its existing sign-up flow', async () => {
  const { route, getSignUpCalls } = loadRegisterRoute()
  const response = await route.POST(request({
    email: 'buyer@example.test',
    password: 'valid-test-password',
    role: 'buyer',
  }))
  assert.equal(response.status, 201)
  assert.equal(getSignUpCalls(), 1)
})

test('public admin registration is rejected before account creation', async () => {
  const { route, getSignUpCalls, getReservationCalls } = loadRegisterRoute()
  const response = await route.POST(request({
    email: 'admin@example.test',
    password: 'valid-test-password',
    role: 'admin',
    authorizationToken: 'a'.repeat(64),
  }))
  assert.equal(response.status, 400)
  assert.equal(getSignUpCalls(), 0)
  assert.equal(getReservationCalls(), 0)
})
