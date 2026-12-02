import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const migration010 = await readFile(
  new URL('../supabase/migrations/010_atomic_order_unnest_fix.sql', import.meta.url),
  'utf8'
)
const migration011 = await readFile(
  new URL('../supabase/migrations/011_atomic_order_alias_and_integrity_fix.sql', import.meta.url),
  'utf8'
)
const databaseTests = await readFile(
  new URL('../supabase/tests/005_database_security_test.sql', import.meta.url),
  'utf8'
)
const atomicOrderRuntimeTests = await readFile(
  new URL('../supabase/tests/011_atomic_order_regression_test.sql', import.meta.url),
  'utf8'
)
const atomicOrderConcurrencyTests = await readFile(
  new URL('./test-atomic-order-concurrency.mjs', import.meta.url),
  'utf8'
)

test('adds an additive migration and pairs the single-array UNNEST calls by ordinality', () => {
  assert.match(migration011, /CREATE OR REPLACE FUNCTION public\.create_marketplace_order\(/i)
  assert.doesNotMatch(migration011, /pg_catalog\.unnest\s*\(\s*v_product_ids\s*,\s*v_quantities\s*\)/i)
  assert.match(
    migration011,
    /FROM pg_catalog\.unnest\(v_product_ids\)\s+WITH ORDINALITY AS product_ids\(product_id, ord\)\s+JOIN pg_catalog\.unnest\(v_quantities\)\s+WITH ORDINALITY AS quantities\(quantity, ord\)\s+USING \(ord\)/i
  )
  const aggregation = migration011.match(/SELECT pg_catalog\.jsonb_agg\([\s\S]*?INTO v_request_items[\s\S]*?USING \(ord\);/i)?.[0]
  assert.ok(aggregation, 'order request aggregation must be present')
  assert.match(aggregation, /product_ids\.product_id::TEXT/i)
  assert.match(aggregation, /quantities\.quantity/i)
  assert.doesNotMatch(aggregation, /\bitem\.(?:product_id|quantity)\b/i)
})

test('rejects mismatched internal arrays before constructing the idempotency request', () => {
  assert.match(
    migration011,
    /array_length\(v_product_ids,\s*1\)[\s\S]*<>\s*COALESCE\(pg_catalog\.array_length\(v_quantities,\s*1\)/i
  )
  assert.ok(
    migration011.indexOf('product and quantity arrays must have matching lengths') <
      migration011.indexOf('FROM pg_catalog.unnest(v_product_ids)')
  )
})

test('keeps the existing function boundary and authenticated-only execution grant', () => {
  assert.match(migration011, /CREATE OR REPLACE FUNCTION public\.create_marketplace_order\(/i)
  assert.match(migration011, /RETURNS JSONB[\s\S]*SECURITY DEFINER/i)
  assert.match(migration011, /SET search_path = pg_catalog, public, auth, pg_temp/i)
  assert.match(
    migration011,
    /REVOKE ALL ON FUNCTION public\.create_marketplace_order\([\s\S]*FROM PUBLIC, anon, authenticated/i
  )
  assert.match(
    migration011,
    /GRANT EXECUTE ON FUNCTION public\.create_marketplace_order\([\s\S]*TO authenticated/i
  )
})

test('database regression suite checks invalid quantities, rollback, duplicate IDs and paired multi-product orders', () => {
  assert.match(databaseTests, /zero quantity unexpectedly succeeded/i)
  assert.match(databaseTests, /fractional quantity unexpectedly succeeded/i)
  assert.match(databaseTests, /Failed order did not roll back/i)
  assert.match(databaseTests, /Duplicate product lines were not aggregated correctly/i)
  assert.match(databaseTests, /Multi-product order did not preserve UUID-to-quantity pairing/i)
  assert.match(databaseTests, /Same-key replay did not return the original order/i)
})

test('prevents numeric infinities and serializes buyer-row updates before order processing', () => {
  assert.match(migration011, /v_quantity::TEXT IN \('NaN', 'Infinity', '-Infinity'\)/i)
  assert.match(migration011, /FROM public\.buyers AS b[\s\S]*FOR NO KEY UPDATE/i)
  assert.doesNotMatch(migration010, /FOR NO KEY UPDATE/i)
})

test('provides executable PostgreSQL regressions for creation, pairing, replay, rollback, and invalid numbers', () => {
  assert.match(atomicOrderRuntimeTests, /public\.create_marketplace_order\(/i)
  assert.match(atomicOrderRuntimeTests, /UUID-to-quantity pairs in the saved request are incorrect/i)
  assert.match(atomicOrderRuntimeTests, /Multi-supplier order did not retain both actual supplier allocations/i)
  assert.match(atomicOrderRuntimeTests, /Same-key replay did not return the original order/i)
  assert.match(atomicOrderRuntimeTests, /Changed request reused an idempotency key/i)
  assert.match(atomicOrderRuntimeTests, /Failed order was not rolled back/i)
  assert.match(atomicOrderRuntimeTests, /'NaN'|'Infinity'|'-Infinity'/i)
  assert.match(atomicOrderRuntimeTests, /ROLLBACK;/i)
})

test('provides an authenticated local-only concurrent PostgreSQL order regression', () => {
  assert.match(atomicOrderConcurrencyTests, /validateSupabaseDatabaseTarget\(process\.env\.SUPABASE_DB_URL\)/)
  assert.match(atomicOrderConcurrencyTests, /target\.target !== 'local'/)
  assert.match(atomicOrderConcurrencyTests, /SET LOCAL ROLE authenticated/)
  assert.match(atomicOrderConcurrencyTests, /'ROLLBACK'/)
})
