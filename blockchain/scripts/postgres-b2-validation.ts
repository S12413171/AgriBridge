import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import {
  canonicalizeEvidence,
  hashEvidence,
  type VersionedEvidence,
} from "../src/evidence.js";
import type { ClaimedTraceabilityEvent } from "../src/outbox-worker.js";

const execFileAsync = promisify(execFile);
const pgBin = process.env.AGRIBRIDGE_PG_BIN
  ?? "D:\\postgresql-17.12-2-windows-x64-binaries\\pgsql\\bin";
const psql = `${pgBin}\\psql.exe`;
const psqlArgs = [
  "-X", "-q", "-h", "127.0.0.1", "-p", process.env.AGRIBRIDGE_PG_PORT ?? "55432",
  "-U", "postgres", "-d", "agribridge_validation", "-v", "ON_ERROR_STOP=1",
  "-A", "-t",
];

function query(sql: string): string {
  return execFileSync(psql, [...psqlArgs, "-c", sql], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

async function concurrentQuery(sql: string): Promise<string> {
  const { stdout } = await execFileAsync(psql, [...psqlArgs, "-c", sql], {
    encoding: "utf8",
    windowsHide: true,
  });
  return stdout.trim();
}

function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function main(): Promise<void> {
  const vectors: VersionedEvidence[] = [
    {
      schema_version: 1,
      event_type: "order_created",
      occurred_at: "2026-12-04T10:00:00.000000Z",
      decimal_quantity: "0.1000",
      optional_value: null,
      items: [
        { unit: "kg", quantity: "1.25" },
        { unit: "pieces", quantity: "2" },
      ],
      empty_list: [],
    },
    {
      schema_version: 2,
      event_type: "verification_resolution",
      resolution: "replacement_requested",
      values: [null, true, false, "2026-12-04T10:00:00.123456Z"],
      nested: { z: "last", a: "first" },
    },
  ];

  for (const vector of vectors) {
    const literal = sqlText(JSON.stringify(vector));
    const sqlCanonical = query(
      `SELECT public.traceability_canonical_json(${literal}::JSONB)`,
    );
    const sqlHash = query(
      `SELECT encode(extensions.digest(convert_to(public.traceability_canonical_json(${literal}::JSONB), 'UTF8'), 'sha256'), 'hex')`,
    );
    assert.equal(sqlCanonical, canonicalizeEvidence(vector));
    assert.equal(sqlHash, hashEvidence(vector).slice(2));
  }

  const storedRows = query(`
    SELECT json_build_object(
      'payload', event.evidence_payload,
      'hash', event.evidence_hash,
      'canonical', public.traceability_canonical_json(event.evidence_payload)
    )::TEXT
    FROM public.blockchain_traceability_outbox AS event
    ORDER BY event.id
  `).split(/\r?\n/).filter(Boolean);
  assert.ok(storedRows.length >= 15, "expected real lifecycle outbox rows");
  for (const line of storedRows) {
    const row = JSON.parse(line) as {
      payload: VersionedEvidence;
      hash: string;
      canonical: string;
    };
    assert.equal(row.canonical, canonicalizeEvidence(row.payload));
    assert.equal(row.hash, hashEvidence(row.payload).slice(2));
  }

  const orderId = query(
    "SELECT id::TEXT FROM public.orders WHERE idempotency_key = 'b2-order-multiline'",
  );
  const orderRow = JSON.parse(query(
    `SELECT row_to_json(order_row)::TEXT FROM public.orders AS order_row WHERE id = '${orderId}'::UUID`,
  )) as { buyer_id: string; created_at: string };
  const evidence = JSON.stringify({
    schema_version: 1,
    event_type: "order_created",
    occurred_at: new Date(orderRow.created_at).toISOString(),
    status: "pending",
  });
  const identity = [
    "'order_created'", "'orders'", `'${orderId}'::UUID`,
    "'concurrent-b2-validation'", "NULL::UUID",
    `'${orderId}'::UUID`, "NULL::UUID", "NULL::UUID",
    `'${orderRow.buyer_id}'::UUID`, "NULL::UUID", "NULL::UUID", "NULL::UUID",
    `public.traceability_opaque_ref('order', '${orderId}'::UUID)`,
    "NULL::UUID", `${sqlText(evidence)}::JSONB`,
  ].join(", ");
  const enqueueSql = `SELECT public.enqueue_traceability_event(${identity})::TEXT`;
  const concurrentIds = await Promise.all(
    Array.from({ length: 6 }, () => concurrentQuery(enqueueSql)),
  );
  assert.equal(new Set(concurrentIds).size, 1, "concurrent duplicate enqueue must return one ID");
  assert.equal(query(`
    SELECT COUNT(*)::TEXT FROM public.blockchain_traceability_outbox
    WHERE event_type = 'order_created' AND source_table = 'orders'
      AND source_record_id = '${orderId}'::UUID
      AND source_revision = 'concurrent-b2-validation'
  `), "1");

  const claimEvidence = sqlText(JSON.stringify({
    schema_version: 1,
    event_type: "product_quality_evidence",
    occurred_at: "2026-12-04T10:00:00.000000Z",
    image_sha256: "0".repeat(64),
    assessment_snapshot_sha256: "1".repeat(64),
  }));
  query(`
    UPDATE public.blockchain_traceability_outbox
    SET retry_after = NOW() + INTERVAL '1 day', lease_id = NULL, lease_until = NULL
    WHERE status IN ('pending', 'submitted', 'confirmed');
    SELECT public.enqueue_traceability_event(
      'product_quality_evidence', 'product_quality_assessments',
      'a2000000-0000-4000-8000-000000000001'::UUID, 'concurrent-claim-a',
      'a2000000-0000-4000-8000-000000000001'::UUID, NULL, NULL,
      'a1000000-0000-4000-8000-000000000001'::UUID, NULL,
      NULL, NULL, NULL,
      public.traceability_opaque_ref('product', 'a2000000-0000-4000-8000-000000000001'::UUID),
      NULL, ${claimEvidence}::JSONB
    );
    SELECT public.enqueue_traceability_event(
      'product_quality_evidence', 'product_quality_assessments',
      'a2000000-0000-4000-8000-000000000002'::UUID, 'concurrent-claim-b',
      'a2000000-0000-4000-8000-000000000002'::UUID, NULL, NULL,
      'a1000000-0000-4000-8000-000000000001'::UUID, NULL,
      NULL, NULL, NULL,
      public.traceability_opaque_ref('product', 'a2000000-0000-4000-8000-000000000002'::UUID),
      NULL, ${claimEvidence}::JSONB
    );
  `);
  const claimStatement = `
    BEGIN; SET LOCAL ROLE service_role;
    SELECT COALESCE(json_agg(claimed), '[]'::JSON)::TEXT
    FROM public.claim_blockchain_traceability_events(1, 30) AS claimed;
    COMMIT;
  `;
  const concurrentClaims = await Promise.all([
    concurrentQuery(claimStatement),
    concurrentQuery(claimStatement),
  ]);
  const claimRows = concurrentClaims.map((value) => JSON.parse(value) as ClaimedTraceabilityEvent[]);
  assert.ok(claimRows.every((rows) => rows.length === 1), "each concurrent worker should claim one event");
  assert.notEqual(claimRows[0][0].id, claimRows[1][0].id, "concurrent workers must claim disjoint rows");

  const signerAddress = "0x3333333333333333333333333333333333333333";
  query(`DELETE FROM public.blockchain_traceability_signer_leases
    WHERE signer_address = '${signerAddress}'`);
  const acquire = `BEGIN; SET LOCAL ROLE service_role;
    SELECT public.acquire_blockchain_traceability_signer_lease('${signerAddress}', 300)::TEXT;
    COMMIT;`;
  const leases = await Promise.all([
    concurrentQuery(acquire),
    concurrentQuery(acquire),
  ]);
  const acquired = leases.filter(Boolean);
  assert.equal(acquired.length, 1, "concurrent workers must acquire one signer lease");
  const firstLease = acquired[0];
  assert.match(firstLease, /^[0-9a-f-]{36}$/i);
  assert.equal(query(`
    UPDATE public.blockchain_traceability_signer_leases
    SET lease_until = NOW() - INTERVAL '1 second'
    WHERE signer_address = '${signerAddress}';
    SELECT 'expired'
  `), "expired");
  const replacementLease = query(`
    BEGIN; SET LOCAL ROLE service_role;
    SELECT public.acquire_blockchain_traceability_signer_lease('${signerAddress}', 300)::TEXT;
    COMMIT;
  `);
  assert.match(replacementLease, /^[0-9a-f-]{36}$/i);
  assert.notEqual(replacementLease, firstLease);
  assert.equal(query(`
    BEGIN; SET LOCAL ROLE service_role;
    SELECT public.release_blockchain_traceability_signer_lease(
      '${signerAddress}', '${firstLease}'::UUID
    )::TEXT;
    COMMIT;
  `), "false", "a stale worker must not release a replacement signer lease");
  assert.equal(query(`
    BEGIN; SET LOCAL ROLE service_role;
    SELECT public.release_blockchain_traceability_signer_lease(
      '${signerAddress}', '${replacementLease}'::UUID
    )::TEXT;
    COMMIT;
  `), "true");

  console.log(JSON.stringify({
    result: "local PostgreSQL canonical hash, concurrent enqueue, and signer leases passed",
    lifecycleRowsChecked: storedRows.length,
    concurrentEnqueueCallers: concurrentIds.length,
    concurrentClaimWorkers: concurrentClaims.length,
    signerLeaseContenders: leases.length,
  }));
}

await main();
