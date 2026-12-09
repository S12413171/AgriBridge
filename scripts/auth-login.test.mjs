import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadLoginRoute(authResult, profileResult) {
  const filename = resolve(root, 'src/app/api/auth/login/route.ts')
  const source = readFileSync(filename, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  let profileLookups = 0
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
      createClient: async () => ({ auth: { signInWithPassword: async () => authResult } }),
    },
  }
  const mockModule = { exports: {} }
  const compiled = new Function('module', 'exports', 'require', output)
  const localRequire = (specifier) => {
    if (Object.hasOwn(aliases, specifier)) return aliases[specifier]
    return require(specifier)
  }
  compiled(mockModule, mockModule.exports, localRequire)
  return { route: mockModule.exports, getProfileLookups: () => profileLookups }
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

test('registration requires a valid role and preserves the missing-role message', () => {
  const schema = loadRegisterSchema()
  const base = { email: 'farmer@example.test', password: 'valid-test-password' }

  assert.equal(schema.safeParse(base).error.issues[0].message, 'Please select a role')
  assert.equal(schema.safeParse({ ...base, role: 'admin' }).success, false)
  assert.equal(schema.safeParse({ ...base, role: 'farmer' }).success, true)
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
  assert.equal(getProfileLookups(), 1)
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
