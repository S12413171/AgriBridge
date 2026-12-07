import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'agribridge-market-cli-'))
const mockFetch = path.join(tempRoot, 'mock-fetch.mjs')
const tsxLoader = import.meta.resolve('tsx')
writeFileSync(mockFetch, `
import os from 'node:os'
os.userInfo = () => ({ username: 'codex' })
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (url.hostname !== 'api.data.gov.in') throw new Error('Unexpected network request')
  if (process.env.CLI_MOCK_API_FAILURE === 'true') return new Response('{}', { status: 503 })
  return new Response(JSON.stringify({ total: 1, records: [{
    state: 'Maharashtra', district: 'Solapur', market: 'Akkalkot', commodity: process.env.CLI_MOCK_COMMODITY || 'Tomato',
    variety: 'Local', grade: 'FAQ', arrival_date: '06/12/2026', min_price: '1000', max_price: '1200', modal_price: '1100'
  }] }), { status: 200, headers: { 'content-type': 'application/json' } })
}
`)

test.after(() => rmSync(tempRoot, { recursive: true, force: true }))

test('sync CLI starts under Node/tsx, loads .env.local, mocks API, and dry-run avoids Supabase', (t) => {
  const cwd = mkdtempSync(path.join(tempRoot, 'sync-cwd-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(path.join(cwd, '.env.local'), [
    'AGMARKNET_API_KEY=cli-smoke-api-key',
    'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:1',
    'SUPABASE_SERVICE_ROLE_KEY=cli-smoke-service-key',
  ].join('\n'))
  const env = { ...process.env }
  delete env.AGMARKNET_API_KEY
  delete env.NEXT_PUBLIC_SUPABASE_URL
  delete env.SUPABASE_SERVICE_ROLE_KEY
  const result = spawnSync(process.execPath, [
    '--conditions=react-server', '--import', pathToFileURL(mockFetch).href, '--import', tsxLoader, path.join(root, 'scripts/sync-agmarknet.ts'), '--dry-run', '--diagnostics', '--commodity=Tomato',
  ], { cwd, encoding: 'utf8', env })

  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const report = JSON.parse(result.stdout)
  assert.equal(report.dry_run, true)
  assert.equal(report.successful, true)
  assert.equal(report.results[0].commodity, 'Tomato')
  assert.equal(report.results[0].accepted, 1)
  assert.equal(report.results[0].request_status, 'succeeded')
  assert.deepEqual(report.results[0].diagnostics.rejection_reason_counts, {})
  assert.deepEqual(report.results[0].diagnostics.raw_commodity_name_frequency.source_name_counts, [{ source_name: 'Tomato', count: 1 }])
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /cli-smoke-(?:api|service)-key/)
})

test('sync CLI treats a valid out-of-scope commodity response as a successful zero-match request', (t) => {
  const cwd = mkdtempSync(path.join(tempRoot, 'excluded-commodity-cwd-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(path.join(cwd, '.env.local'), 'AGMARKNET_API_KEY=cli-smoke-api-key\n')
  const result = spawnSync(process.execPath, [
    '--conditions=react-server', '--import', pathToFileURL(mockFetch).href, '--import', tsxLoader,
    path.join(root, 'scripts/sync-agmarknet.ts'), '--dry-run', '--diagnostics', '--commodity=Onion',
  ], { cwd, encoding: 'utf8', env: { ...process.env, CLI_MOCK_COMMODITY: 'Onion Green' } })

  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const report = JSON.parse(result.stdout), resultRow = report.results[0]
  assert.equal(resultRow.request_status, 'succeeded')
  assert.equal(resultRow.accepted, 0)
  assert.equal(resultRow.excluded_other_commodity, 1)
  assert.equal(resultRow.rejected, 0)
  assert.equal(resultRow.status, 'succeeded')
  assert.deepEqual(resultRow.diagnostics.raw_commodity_name_frequency.source_name_counts, [{ source_name: 'Onion Green', count: 1 }])
})

test('target checker starts under Node/tsx, loads .env.local, and preserves process environment precedence', (t) => {
  const cwd = mkdtempSync(path.join(tempRoot, 'target-cwd-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(path.join(cwd, '.env.local'), [
    'NEXT_PUBLIC_SUPABASE_URL=https://invalid-project.supabase.co',
    'SUPABASE_EXPECTED_PROJECT_REF=invalid-project',
    'AGMARKNET_ALLOW_HOSTED_WRITES=true',
  ].join('\n'))
  const result = spawnSync(process.execPath, [
    '--conditions=react-server', '--import', pathToFileURL(mockFetch).href, '--import', tsxLoader, path.join(root, 'scripts/check-agmarknet-target.ts'),
  ], { cwd, encoding: 'utf8', env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321', AGMARKNET_ALLOW_HOSTED_WRITES: 'false' } })

  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /AGMARKNET target validated: local Supabase\./)
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /invalid-project/)
})

test('sync CLI returns distinct nonzero exit codes for invalid arguments and failed synchronization', (t) => {
  const cwd = mkdtempSync(path.join(tempRoot, 'exit-codes-cwd-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(path.join(cwd, '.env.local'), 'AGMARKNET_API_KEY=cli-smoke-api-key\n')
  const executable = path.join(root, 'scripts/sync-agmarknet.ts')
  const common = ['--conditions=react-server', '--import', pathToFileURL(mockFetch).href, '--import', tsxLoader, executable]
  const invalidArgument = spawnSync(process.execPath, [...common, '--dry-run', '--commodity=unknown'], { cwd, encoding: 'utf8', env: process.env })
  assert.equal(invalidArgument.status, 2, invalidArgument.stderr)
  assert.match(invalidArgument.stderr, /Unsupported commodity\./)

  const failedSync = spawnSync(process.execPath, [...common, '--dry-run', '--commodity=Tomato'], {
    cwd, encoding: 'utf8', env: { ...process.env, CLI_MOCK_API_FAILURE: 'true' },
  })
  assert.equal(failedSync.status, 1, `${failedSync.stdout}\n${failedSync.stderr}`)
  assert.equal(JSON.parse(failedSync.stdout).successful, false)
  assert.doesNotMatch(`${failedSync.stdout}\n${failedSync.stderr}`, /cli-smoke-api-key/)
})
