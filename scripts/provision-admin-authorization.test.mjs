import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import test from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function run(command, args, options) {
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

function makeFixture() {
  const fixture = mkdtempSync(join(tmpdir(), 'agribridge-admin-auth-'))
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

test('admin authorization CLI loads .env.local and writes only a hashed token', async (t) => {
  const fixture = makeFixture()
  t.after(() => rmSync(fixture, { recursive: true, force: true }))

  let authorizationPayload = null
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/rest/v1/users') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', role: 'admin' }))
      return
    }
    if (request.method === 'POST' && url.pathname === '/rest/v1/admin_authorizations') {
      let body = ''
      request.on('data', (chunk) => { body += chunk })
      request.on('end', () => {
        authorizationPayload = JSON.parse(body)
        response.writeHead(201, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ id: '22222222-2222-4222-8222-222222222222' }))
      })
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  t.after(() => new Promise((resolvePromise) => server.close(resolvePromise)))
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  writeFileSync(join(fixture, '.env.local'), [
    `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:${address.port}`,
    'NEXT_PUBLIC_SUPABASE_ANON_KEY=isolated-test-anon-key',
    'SUPABASE_SERVICE_ROLE_KEY=isolated-test-service-key',
    '',
  ].join('\n'))

  const env = { ...process.env }
  delete env.NEXT_PUBLIC_SUPABASE_URL
  delete env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  delete env.SUPABASE_SERVICE_ROLE_KEY

  const npmCli = process.env.npm_execpath
  assert.ok(npmCli)
  const result = await run(
    process.execPath,
    [npmCli, 'run', 'admin:authorize', '--', '--kind', 'initial_enrollment', '--email', 'admin@demo.com', '--ttl-minutes', '60'],
    { cwd: fixture, env },
  )

  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /Authorization kind: initial_enrollment/)
  assert.match(result.stdout, /One-time token/)
  const token = result.stdout.trim().split('\n').at(-1)
  assert.match(token, /^[a-f0-9]{64}$/)
  assert.ok(authorizationPayload)
  assert.equal(authorizationPayload.kind, 'initial_enrollment')
  assert.equal(authorizationPayload.target_email, null)
  assert.equal(authorizationPayload.target_user_id, '11111111-1111-4111-8111-111111111111')
  assert.equal(
    authorizationPayload.token_hash,
    createHash('sha256').update(token).digest('hex'),
  )
  assert.equal(authorizationPayload.token_hash.length, 64)
})

test('admin authorization CLI exits nonzero for invalid arguments', async (t) => {
  const fixture = makeFixture()
  t.after(() => rmSync(fixture, { recursive: true, force: true }))

  const npmCli = process.env.npm_execpath
  assert.ok(npmCli)
  const result = await run(
    process.execPath,
    [npmCli, 'run', 'admin:authorize', '--', '--kind', 'invalid', '--email', 'admin@demo.com'],
    { cwd: fixture, env: { ...process.env } },
  )

  assert.equal(result.code, 1)
  assert.match(result.stderr, /Use --kind registration/)
})
