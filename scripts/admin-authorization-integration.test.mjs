import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { validateSupabaseDatabaseTarget } from './lib/hosted-test-target.mjs'
import { hashAdminAuthorizationToken } from '../src/lib/face-auth/authorization.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const typescript = require('typescript')
const databaseUrl = process.env.SUPABASE_DB_URL
const databaseTarget = databaseUrl ? validateSupabaseDatabaseTarget(databaseUrl) : null

if (databaseTarget && databaseTarget.target !== 'local') {
  throw new Error('Admin authorization integration tests are local-only.')
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      resolvePromise({ code: code ?? 1, signal, stdout, stderr })
    })
  })
}

function makeCliFixture() {
  const fixture = mkdtempSync(join(tmpdir(), 'agribridge-admin-auth-pg-'))
  mkdirSync(join(fixture, 'scripts'))
  mkdirSync(join(fixture, 'src', 'lib', 'supabase'), { recursive: true })
  mkdirSync(join(fixture, 'src', 'lib', 'face-auth'), { recursive: true })
  copyFileSync(
    join(root, 'scripts', 'provision-admin-authorization.ts'),
    join(fixture, 'scripts', 'provision-admin-authorization.ts'),
  )
  copyFileSync(
    join(root, 'src', 'lib', 'supabase', 'admin.ts'),
    join(fixture, 'src', 'lib', 'supabase', 'admin.ts'),
  )
  copyFileSync(
    join(root, 'src', 'lib', 'face-auth', 'authorization.ts'),
    join(fixture, 'src', 'lib', 'face-auth', 'authorization.ts'),
  )
  symlinkSync(join(root, 'node_modules'), join(fixture, 'node_modules'), 'junction')
  writeFileSync(join(fixture, 'package.json'), JSON.stringify({
    private: true,
    scripts: {
      'admin:authorize': 'node --conditions=react-server --import tsx scripts/provision-admin-authorization.ts',
    },
  }))
  return fixture
}

function loadFaceAuthServer(adminClient) {
  const source = require('node:fs').readFileSync(
    join(root, 'src', 'lib', 'face-auth', 'server.ts'),
    'utf8',
  )
  const output = typescript.transpileModule(source, {
    compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022 },
  }).outputText
  const mockModule = { exports: {} }
  const aliases = {
    'server-only': {},
    '@/lib/face-auth/authorization': { hashAdminAuthorizationToken },
    '@/lib/face-auth/config': {
      FACE_CHALLENGE_TTL_MS: 60_000,
      FACE_CHALLENGE_WINDOW_MS: 60_000,
      faceAuthEnabled: () => true,
      getFaceServiceConfig: () => ({}),
    },
    '@/lib/supabase/admin': { getSupabaseAdmin: () => adminClient },
    '@/lib/supabase/server': { createClient: async () => ({}) },
    '@/lib/auth/server': { getAuthenticatedIdentity: async () => null },
  }
  const compiled = new Function('module', 'exports', 'require', output)
  compiled(mockModule, mockModule.exports, (specifier) => {
    if (Object.hasOwn(aliases, specifier)) return aliases[specifier]
    return require(specifier)
  })
  return mockModule.exports
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

test('provisioned admin token validates and completes enrollment against isolated PostgreSQL', {
  skip: databaseTarget ? false : 'Set SUPABASE_DB_URL to a loopback PostgreSQL database with migrations 027 and 028.',
}, async (t) => {
  const psql = process.env.PSQL_PATH || 'psql'
  const psqlArgs = [
    '--no-psqlrc',
    '--set=ON_ERROR_STOP=1',
    '--no-align',
    '--tuples-only',
    `--dbname=${databaseTarget.database}`,
  ]
  const psqlEnv = {
    ...process.env,
    PGHOST: databaseTarget.host,
    PGPORT: databaseTarget.port,
    PGUSER: databaseTarget.user,
    PGPASSWORD: databaseTarget.password,
    PGDATABASE: databaseTarget.database,
    PGSSLMODE: databaseTarget.sslmode,
  }
  const runSql = (sql) => {
    const result = spawnSync(psql, psqlArgs, {
      encoding: 'utf8',
      env: psqlEnv,
      input: sql,
    })
    if (result.error || result.status !== 0) {
      return {
        ok: false,
        output: result.stdout || '',
        error: result.stderr || '',
      }
    }
    return { ok: true, output: result.stdout.trim(), error: '' }
  }

  const prerequisite = runSql(`
    SELECT to_regprocedure('public.validate_admin_face_authorization(text,uuid,timestamptz)') IS NOT NULL
       AND to_regprocedure('public.complete_admin_face_enrollment(text,uuid,timestamptz)') IS NOT NULL
       AND to_regclass('public.admin_authorizations') IS NOT NULL
       AND to_regclass('public.face_verification_templates') IS NOT NULL;
  `)
  assert.ok(prerequisite.ok && prerequisite.output === 't',
    'Local migrations 027 and 028 must already be applied; this test does not apply migrations.')

  const userId = randomUUID()
  const email = `admin-auth-it-${process.pid}-${Date.now()}@example.test`
  const fixture = makeCliFixture()
  let tokenHash = ''
  let server
  let serverUrl = ''
  let mockServerFailure = ''
  const mockRequests = []
  let dbFixtureCreated = false

  t.after(async () => {
    if (server) await new Promise((resolvePromise) => server.close(resolvePromise))
    if (dbFixtureCreated) {
      const cleanup = runSql(`
        DELETE FROM public.admin_authorizations WHERE token_hash = ${sqlLiteral(tokenHash)};
        DELETE FROM public.face_verification_templates WHERE user_id = ${sqlLiteral(userId)}::uuid;
        DELETE FROM public.users WHERE id = ${sqlLiteral(userId)}::uuid;
      `)
      assert.ok(cleanup.ok, 'Local PostgreSQL integration fixtures must be removed.')
    }
    rmSync(fixture, { recursive: true, force: true })
  })

  const setup = runSql(`
    INSERT INTO public.users (id, email, phone, password_hash, role, is_verified)
    VALUES (${sqlLiteral(userId)}::uuid, ${sqlLiteral(email)}, NULL, '', 'admin', TRUE);
  `)
  assert.ok(setup.ok, 'Could not create an isolated local admin fixture.')
  dbFixtureCreated = true

  server = createServer((request, response) => {
    mockRequests.push(`${request.method} ${new URL(request.url, 'http://127.0.0.1').pathname}`)
    const handleRequest = async () => {
      const url = new URL(request.url, 'http://127.0.0.1')
      if (request.method === 'GET' && url.pathname === '/rest/v1/users') {
        const profile = runSql(`
          SELECT COALESCE(
            json_agg(json_build_object('id', id, 'role', role)),
            '[]'::json
          )::text
          FROM public.users
          WHERE email = ${sqlLiteral(email)};
        `)
        if (!profile.ok) throw new Error('Local profile lookup failed.')
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(profile.output)
        return
      }
      if (request.method === 'POST' && url.pathname === '/rest/v1/admin_authorizations') {
        let body = ''
        for await (const chunk of request) body += chunk
        const authorization = JSON.parse(body)
        if (
          authorization.kind !== 'initial_enrollment'
          || authorization.target_user_id !== userId
          || authorization.target_email !== null
          || !/^[a-f0-9]{64}$/.test(authorization.token_hash)
        ) {
          throw new Error('CLI authorization payload was invalid.')
        }
        tokenHash = authorization.token_hash
        const inserted = runSql(`
          INSERT INTO public.admin_authorizations (
            kind, token_hash, target_email, target_user_id, expires_at
          )
          VALUES (
            'initial_enrollment',
            ${sqlLiteral(tokenHash)},
            NULL,
            ${sqlLiteral(userId)}::uuid,
            ${sqlLiteral(authorization.expires_at)}::timestamptz
          )
          RETURNING json_build_object('id', id)::text;
        `)
        if (!inserted.ok) throw new Error('Local authorization insert failed.')
        const insertedRow = inserted.output.split(/\r?\n/).find((line) => line.startsWith('{'))
        if (!insertedRow) throw new Error('Local authorization response was invalid.')
        response.writeHead(201, { 'content-type': 'application/json' })
        response.end(insertedRow)
        return
      }
      response.writeHead(404)
      response.end()
    }

    handleRequest().catch((error) => {
      mockServerFailure = error instanceof Error ? error.message : 'Unknown local REST shim failure.'
      if (!response.headersSent) response.writeHead(500)
      response.end('Local isolated test failure.')
    })
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  serverUrl = `http://127.0.0.1:${address.port}`

  writeFileSync(join(fixture, '.env.local'), [
    `NEXT_PUBLIC_SUPABASE_URL=${serverUrl}`,
    'NEXT_PUBLIC_SUPABASE_ANON_KEY=local-isolated-test-anon',
    'SUPABASE_SERVICE_ROLE_KEY=local-isolated-test-service',
    '',
  ].join('\n'))

  const childEnv = { ...process.env }
  delete childEnv.NEXT_PUBLIC_SUPABASE_URL
  delete childEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY
  delete childEnv.SUPABASE_SERVICE_ROLE_KEY
  delete childEnv.SUPABASE_ALLOW_HOSTED_TESTING
  delete childEnv.SUPABASE_EXPECTED_PROJECT_REF

  const npmCli = process.env.npm_execpath
  assert.ok(npmCli, 'Run this integration test through npm so the CLI can be invoked.')
  const cliResult = await run(
    process.execPath,
    [
      npmCli,
      'run',
      'admin:authorize',
      '--',
      '--kind',
      'initial_enrollment',
      '--email',
      email,
      '--ttl-minutes',
      '60',
    ],
    { cwd: fixture, env: childEnv },
  )
  const rawTokenMatch = cliResult.stdout.match(/(?:^|\r?\n)([a-f0-9]{64})(?:\r?\n)?$/)
  const safeCliError = cliResult.stderr.replace(/[a-f0-9]{64}/gi, '[REDACTED]')
  assert.equal(
    cliResult.code,
    0,
    [
      safeCliError,
      mockServerFailure,
      mockRequests.join(', '),
    ].filter(Boolean).join(' ') || 'The isolated provisioning CLI must succeed.',
  )
  assert.ok(rawTokenMatch, 'The CLI must emit one fresh 64-character token.')
  const rawToken = rawTokenMatch[1]
  tokenHash = hashAdminAuthorizationToken(rawToken)

  const persisted = runSql(`
    SELECT json_build_object(
      'kind', kind,
      'token_hash', token_hash,
      'target_user_id', target_user_id,
      'expires_at', expires_at,
      'consumed_at', consumed_at,
      'revoked_at', revoked_at
    )::text
    FROM public.admin_authorizations
    WHERE token_hash = ${sqlLiteral(tokenHash)};
  `)
  assert.ok(persisted.ok, 'The generated authorization must be persisted.')
  const authorizationRecord = JSON.parse(persisted.output)
  assert.ok(authorizationRecord.token_hash === tokenHash,
    'The database must store the CLI SHA-256 token hash, not the raw token.')
  assert.equal(authorizationRecord.kind, 'initial_enrollment')
  assert.equal(authorizationRecord.target_user_id, userId)
  assert.ok(Date.parse(authorizationRecord.expires_at) > Date.now())
  assert.equal(authorizationRecord.consumed_at, null)
  assert.equal(authorizationRecord.revoked_at, null)

  const rpcCalls = []
  const adminClient = {
    async rpc(name, args) {
      rpcCalls.push({ name, args })
      if (!['validate_admin_face_authorization', 'complete_admin_face_enrollment'].includes(name)) {
        return { data: null, error: { code: '42883', message: 'RPC unavailable' } }
      }
      const sqlFunction = `public.${name}`
      const query = `
        SET ROLE service_role;
        SELECT ${sqlFunction}(
          ${sqlLiteral(args.p_token_hash)}::text,
          ${sqlLiteral(args.p_user_id)}::uuid,
          ${sqlLiteral(args.p_now)}::timestamptz
        );
        RESET ROLE;
      `
      const result = runSql(query)
      if (!result.ok) {
        if (result.error.includes('INVALID_ADMIN_AUTHORIZATION')) {
          return { data: null, error: { code: 'P0001', message: 'INVALID_ADMIN_AUTHORIZATION' } }
        }
        if (result.error.includes('ADMIN_ENROLLMENT_INCOMPLETE')) {
          return { data: null, error: { code: 'P0001', message: 'ADMIN_ENROLLMENT_INCOMPLETE' } }
        }
        return { data: null, error: { code: 'XX000', message: 'Local RPC failed' } }
      }
      const lines = result.output.split(/\r?\n/).filter((line) => line && line !== 'SET' && line !== 'RESET')
      return { data: lines.at(-1), error: null }
    },
    from(table) {
      assert.equal(table, 'admin_authorizations')
      return {
        select() {
          return {
            eq(column, value) {
              assert.equal(column, 'token_hash')
              assert.ok(/^[a-f0-9]{64}$/.test(value))
              return {
                async maybeSingle() {
                  const record = runSql(`
                    SELECT COALESCE((
                      SELECT json_build_object(
                        'kind', kind,
                        'target_user_id', target_user_id,
                        'claimed_user_id', claimed_user_id,
                        'expires_at', expires_at,
                        'consumed_at', consumed_at,
                        'revoked_at', revoked_at
                      )
                      FROM public.admin_authorizations
                      WHERE token_hash = ${sqlLiteral(value)}
                    ), 'null'::json)::text;
                  `)
                  if (!record.ok) return { data: null, error: { code: 'XX000' } }
                  return { data: JSON.parse(record.output), error: null }
                },
              }
            },
          }
        },
      }
    },
  }
  const backend = loadFaceAuthServer(adminClient)

  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    await assert.rejects(
      backend.validateAdminEnrollmentAuthorization(rawToken, randomUUID()),
      (error) => error.message === 'INVALID_ADMIN_AUTHORIZATION',
    )
    assert.ok(
      warnings.some(([, details]) => details?.reason === 'target_user_mismatch'),
      'Diagnostics must identify a target mismatch without disclosing token material.',
    )
  } finally {
    console.warn = originalWarn
  }
  const warningText = JSON.stringify(warnings)
  assert.ok(!warningText.includes(rawToken) && !warningText.includes(tokenHash))

  const kind = await backend.validateAdminEnrollmentAuthorization(rawToken, userId)
  assert.equal(kind, 'initial_enrollment')
  assert.equal(rpcCalls.at(-1).name, 'validate_admin_face_authorization')
  assert.ok(rpcCalls.at(-1).args.p_token_hash === tokenHash,
    'The backend must hash the raw token before calling the validation RPC.')
  assert.equal(rpcCalls.at(-1).args.p_user_id, userId)

  const afterValidation = runSql(`
    SELECT consumed_at IS NULL
    FROM public.admin_authorizations
    WHERE token_hash = ${sqlLiteral(tokenHash)};
  `)
  assert.ok(afterValidation.ok && afterValidation.output === 't',
    'Validation must not consume a fresh authorization.')

  const template = runSql(`
    INSERT INTO public.face_verification_templates (
      user_id, encrypted_template, encryption_nonce, encryption_tag,
      encryption_key_version, model_version, consent_version, consented_at
    )
    VALUES (
      ${sqlLiteral(userId)}::uuid,
      decode('01', 'hex'),
      decode(repeat('02', 12), 'hex'),
      decode(repeat('03', 16), 'hex'),
      'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', NOW()
    );
  `)
  assert.ok(template.ok, 'The local synthetic template fixture must be created.')

  await backend.completeAdminEnrollment(rawToken, userId)
  assert.equal(rpcCalls.at(-1).name, 'complete_admin_face_enrollment')
  assert.ok(rpcCalls.at(-1).args.p_token_hash === tokenHash,
    'Completion must use the same SHA-256 token hash as validation.')
  const completed = runSql(`
    SELECT consumed_at IS NOT NULL
    FROM public.admin_authorizations
    WHERE token_hash = ${sqlLiteral(tokenHash)};
  `)
  assert.ok(completed.ok && completed.output === 't',
    'A valid enrollment must consume the authorization only at completion.')

  console.warn = (...args) => warnings.push(args)
  try {
    await assert.rejects(
      backend.completeAdminEnrollment(rawToken, userId),
      (error) => error.message === 'INVALID_ADMIN_AUTHORIZATION',
    )
    assert.ok(
      warnings.some(([, details]) => details?.reason === 'token_already_consumed'),
      'Diagnostics must distinguish a consumed token without logging it.',
    )
  } finally {
    console.warn = originalWarn
  }
  const finalWarningText = JSON.stringify(warnings)
  assert.ok(!finalWarningText.includes(rawToken) && !finalWarningText.includes(tokenHash))
})
