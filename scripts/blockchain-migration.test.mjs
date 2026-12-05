import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const migrationPath = new URL('../blockchain/proposed-migration-020.sql', import.meta.url)
const apiPath = new URL('../src/app/api/traceability/route.ts', import.meta.url)
const workerPath = new URL('../blockchain/src/outbox-worker.ts', import.meta.url)

function quotedErrorCodes(source) {
  return [...new Set([...source.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]))].sort()
}

test('worker, RPC validation and persisted error-code constraint stay synchronized', async () => {
  const [migration, worker] = await Promise.all([
    readFile(migrationPath, 'utf8'),
    readFile(workerPath, 'utf8'),
  ])
  const workerList = worker.match(
    /export const TRACEABILITY_ERROR_CODES = \[([\s\S]*?)\] as const/,
  )
  const constraint = migration.match(
    /last_error_code TEXT CHECK \(last_error_code IS NULL OR last_error_code IN \(([\s\S]*?)\)\),/i,
  )
  const failFunction = migration.match(
    /CREATE OR REPLACE FUNCTION public\.fail_blockchain_traceability_event\([\s\S]*?\$function\$;/i,
  )

  assert.ok(workerList)
  assert.ok(constraint)
  assert.ok(failFunction)
  const workerCodes = [...workerList[1].matchAll(/"([A-Z_]+)"/g)]
    .map((match) => match[1])
    .sort()
  assert.deepEqual(quotedErrorCodes(constraint[1]), workerCodes)
  assert.deepEqual(
    quotedErrorCodes(failFunction[0]).filter((code) => workerCodes.includes(code)),
    workerCodes,
  )
  assert.match(failFunction[0], /p_error_code IS NULL OR p_error_code NOT IN/)
})

test('confirmation, failed-event recovery and submitted retries preserve their lifecycle', async () => {
  const migration = await readFile(migrationPath, 'utf8')
  const recoveryFunction = migration.match(
    /CREATE OR REPLACE FUNCTION public\.recover_failed_blockchain_traceability_event\([\s\S]*?\$function\$;/i,
  )
  assert.match(migration, /receipt_poll_attempts INTEGER NOT NULL DEFAULT 0/i)
  assert.match(migration, /receipt_poll_attempts = event\.receipt_poll_attempts\s*\+\s*CASE WHEN event\.status = 'submitted' THEN 1 ELSE 0 END/i)
  assert.match(migration, /event\.status = 'submitted' AND p_retryable IS TRUE THEN 'submitted'/i)
  assert.match(migration, /confirmation_block_hash IS NOT NULL\s+AND\s+confirmation_block_hash IS DISTINCT FROM p_block_hash/i)
  assert.ok(recoveryFunction)
  assert.match(recoveryFunction[0], /last_error_code IN \('TX_REVERTED'\)/i)
})

test('migration 020 remains proposal-only and defines immutable, private evidence', async () => {
  const migration = await readFile(migrationPath, 'utf8')
  assert.match(migration, /PROPOSAL ONLY/i)
  assert.match(migration, /UNIQUE \(event_type, source_table, source_record_id, source_revision\)/i)
  assert.match(migration, /id UUID PRIMARY KEY DEFAULT gen_random_uuid\(\)/i)
  assert.match(migration, /blockchain_traceability_outbox_immutable/i)
  assert.match(migration, /TRACEABILITY_EVIDENCE_IMMUTABLE/i)
  assert.match(migration, /REVOKE ALL ON public\.blockchain_traceability_entities, public\.blockchain_traceability_outbox/i)
  assert.match(migration, /FOR UPDATE SKIP LOCKED/i)
  assert.match(migration, /lease_until <= NOW\(\)/i)
  assert.match(migration, /submission_attempts INTEGER NOT NULL DEFAULT 0/i)
  assert.match(migration, /reconciliation_attempts INTEGER NOT NULL DEFAULT 0/i)
  assert.match(migration, /retry_after TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/i)
  assert.match(migration, /confirmation_block_number/i)
  assert.match(migration, /confirmation_block_hash/i)
  assert.match(migration, /TRACEABILITY_IDEMPOTENCY_CONFLICT/i)
  assert.match(migration, /v_payload - 'salt'/i)
  assert.match(migration, /image_sha256/i)
  assert.match(migration, /assessment_snapshot_sha256/i)
  assert.match(migration, /route_snapshot_sha256/i)
  assert.match(migration, /allocation_snapshot_sha256/i)
  assert.match(migration, /verification_snapshot_sha256/i)
  assert.doesNotMatch(
    migration,
    /'manual_quality_notes'\s*,|'device_lat'\s*,|'device_lng'\s*,|'location_lat'\s*,|'location_lng'\s*,|'route_data'\s*,|'evidence_path'\s*,/i,
  )
})

test('lifecycle events are attached to transaction-boundary source mutations', async () => {
  const migration = await readFile(migrationPath, 'utf8')
  for (const trigger of [
    'blockchain_traceability_quality_event',
    'blockchain_traceability_order_quality_snapshot',
    'blockchain_traceability_order_event',
    'blockchain_traceability_verification_event',
    'blockchain_traceability_resolution_event',
    'blockchain_traceability_dispatch_event',
  ]) {
    assert.match(migration, new RegExp(`CREATE TRIGGER ${trigger}`, 'i'))
  }
  assert.match(migration, /CREATE CONSTRAINT TRIGGER blockchain_traceability_allocation_event/i)
  assert.match(migration, /DEFERRABLE INITIALLY DEFERRED/i)
  assert.match(migration, /SELECT COUNT\(\*\),\s*COALESCE\(jsonb_agg/i)
  assert.match(migration, /'line_count', v_line_count/i)
  assert.match(migration, /AFTER INSERT OR UPDATE OF status ON public\.orders/i)
  assert.match(migration, /AFTER INSERT OR UPDATE OF dispatch_snapshot ON public\.logistics_routes/i)
  assert.match(migration, /ON CONFLICT \(event_type, source_table, source_record_id, source_revision\) DO NOTHING/i)
  assert.match(migration, /delivery_confirmed/i)
  assert.match(migration, /verification_rejected/i)
  assert.match(migration, /verification_resolution/i)
  assert.doesNotMatch(migration, /verification_resolved/i)
  assert.match(migration, /NEW\.order_id, NEW\.farmer_id::TEXT/i)
  assert.match(migration, /ON public\.order_supplier_allocations/i)
  assert.match(migration, /event\.farmer_id = farmer\.id/i)
  assert.match(migration, /buyer\.user_id = v_user_id/i)
  assert.match(migration, /v_role = 'buyer'/i)
  assert.match(migration, /v_role = 'farmer'/i)
  assert.match(migration, /p_limit > 201/i)
  assert.match(migration, /FROM PUBLIC, anon, authenticated, service_role/i)
  assert.match(migration, /TO service_role/i)
  assert.match(migration, /TO authenticated/i)
})

test('read API requires identity and only requests authorized metadata', async () => {
  const route = await readFile(apiPath, 'utf8')
  assert.match(route, /getAuthenticatedIdentity\(\)/)
  assert.match(route, /get_authorized_traceability_events/)
  assert.match(route, /status: 401/)
  assert.match(route, /status: 403/)
  assert.match(route, /limit > 200/)
  assert.match(route, /before_created_at/)
  assert.match(route, /next_cursor/)
  assert.doesNotMatch(route, /getSupabaseAdmin|blockchain_traceability_outbox|evidence_payload/)
})

test('B2.2 hosted preparation and B3 Sepolia safeguards are present', async () => {
  const [catalog, lifecycle, hardhat, deploy, worker] = await Promise.all([
    readFile(new URL('../blockchain/test/hosted-b2.2-catalog.sql', import.meta.url), 'utf8'),
    readFile(new URL('../blockchain/test/hosted-b2.2-lifecycle.sql', import.meta.url), 'utf8'),
    readFile(new URL('../blockchain/hardhat.config.ts', import.meta.url), 'utf8'),
    readFile(new URL('../blockchain/scripts/deploy-testnet.ts', import.meta.url), 'utf8'),
    readFile(new URL('../blockchain/scripts/process-outbox.ts', import.meta.url), 'utf8'),
  ])
  assert.match(catalog, /SET LOCAL TRANSACTION READ ONLY/)
  assert.match(catalog, /btcfpfmiyuwqkxltimin/)
  assert.match(lifecycle, /BEGIN;/)
  assert.match(lifecycle, /SET CONSTRAINTS ALL IMMEDIATE/)
  assert.match(lifecycle, /ROLLBACK;/)
  assert.match(hardhat, /11155111/)
  assert.match(deploy, /Sepolia deployment is disabled/)
  assert.match(deploy, /btcfpfmiyuwqkxltimin/)
  assert.match(worker, /networkProfile === "sepolia"/)
  assert.match(worker, /TRACEABILITY_TESTNET_HOSTED_ACTIVATION/)
  assert.match(worker, /confirmations < 2/)
})
