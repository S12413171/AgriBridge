import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = ts.transpileModule(
  (await import('node:fs')).readFileSync(resolve(root, 'src/lib/logistics/historical-route.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText
const commonJsModule = { exports: {} }
new Function('module', 'exports', source)(commonJsModule, commonJsModule.exports)
const { fetchSavedHistoricalRoute } = commonJsModule.exports

test('historical route API failure does not invalidate the loaded order detail', async () => {
  const result = await fetchSavedHistoricalRoute('order-1', async () => new Response('{}', { status: 500 }))
  assert.equal(result.route, null)
  assert.match(result.error.message, /request failed/i)
})

test('network failure is reported separately from the order detail request', async () => {
  const networkError = new Error('network unavailable')
  const result = await fetchSavedHistoricalRoute('order-1', async () => {
    throw networkError
  })
  assert.equal(result.route, null)
  assert.equal(result.error, networkError)
})

test('only a saved historical route is accepted', async () => {
  const savedRoute = {
    order_id: 'order-1',
    order_reference: 'AGB-1',
    historical: true,
    estimated_duration_minutes: 25,
    total_distance_km: 12,
    route_geometry: null,
    stops: [],
  }
  const result = await fetchSavedHistoricalRoute('order-1', async () => Response.json(savedRoute))
  assert.deepEqual(result.route, savedRoute)

  const recalculatedRoute = await fetchSavedHistoricalRoute(
    'order-1',
    async () => Response.json({ ...savedRoute, historical: false }),
  )
  assert.equal(recalculatedRoute.route, null)

  const invalidEstimate = await fetchSavedHistoricalRoute(
    'order-1',
    async () => Response.json({ ...savedRoute, estimated_duration_minutes: -1 }),
  )
  assert.equal(invalidEstimate.route, null)

  const invalidStop = await fetchSavedHistoricalRoute(
    'order-1',
    async () => Response.json({
      ...savedRoute,
      stops: [{
        sequence: 1,
        type: 'pickup',
        location: { lat: 100, lng: 73 },
        products: [],
      }],
    }),
  )
  assert.equal(invalidStop.route, null)
})
