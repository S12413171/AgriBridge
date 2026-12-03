import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = ts.transpileModule(
  (await import('node:fs')).readFileSync(resolve(root, 'src/lib/auth/paths.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText
const transpiledModule = { exports: {} }
new Function('module', 'exports', source)(transpiledModule, transpiledModule.exports)
const { roleDashboardPath, rolePostLoginPath } = transpiledModule.exports

test('authenticated roles land on their own dashboards', () => {
  assert.equal(roleDashboardPath('farmer'), '/farmer/dashboard')
  assert.equal(roleDashboardPath('buyer'), '/buyer/dashboard')
  assert.equal(roleDashboardPath('admin'), '/admin/dashboard')
})

test('login preserves a same-role deep link and query string', () => {
  assert.equal(
    rolePostLoginPath('farmer', '/farmer/products?create=1'),
    '/farmer/products?create=1',
  )
})

test('buyer login preserves only a valid marketplace purchase context', () => {
  const productId = '30000000-0000-4000-8000-000000000001'
  assert.equal(
    rolePostLoginPath('buyer', `/marketplace?purchase=${productId}&quantity=50`),
    `/marketplace?purchase=${productId}&quantity=50`,
  )
  assert.equal(
    rolePostLoginPath('farmer', `/marketplace?purchase=${productId}&quantity=50`),
    '/farmer/dashboard',
  )
  assert.equal(rolePostLoginPath('buyer', `/marketplace?purchase=${productId}&quantity=0`), '/buyer/dashboard')
  assert.equal(rolePostLoginPath('buyer', `/marketplace?purchase=${productId}&quantity=1e2`), '/buyer/dashboard')
  assert.equal(rolePostLoginPath('buyer', '/marketplace?purchase=not-a-uuid&quantity=50'), '/buyer/dashboard')
})

test('login rejects cross-role and external redirect paths', () => {
  assert.equal(rolePostLoginPath('buyer', '/admin/dashboard'), '/buyer/dashboard')
  assert.equal(rolePostLoginPath('farmer', 'https://example.com/farmer/dashboard'), '/farmer/dashboard')
  assert.equal(rolePostLoginPath('farmer', '/farmer/../admin/dashboard'), '/farmer/dashboard')
  assert.equal(rolePostLoginPath('admin', '//example.com/admin/dashboard'), '/admin/dashboard')
})
