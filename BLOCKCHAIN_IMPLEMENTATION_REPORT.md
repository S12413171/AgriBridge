# AgriBridge Blockchain Traceability — B2.1 Validation Report

## Outcome and boundaries

Phase B1 supplies the isolated Solidity/Hardhat/ethers foundation. Phase B2
connects transactional marketplace events to a proposal-only outbox, a bounded
server-side worker, and an authenticated metadata API. B2.1 corrects the
evidence snapshots, deferred allocation timing, duplicate enqueue behavior,
worker retry/reconciliation semantics, grants, and read isolation.

The corrected migration was applied only to a disposable native PostgreSQL
17.12 database at `127.0.0.1:55432`. Migrations 001–017 and 019 were replayed
there; migration 018 could not be replayed because the installed PostgreSQL
distribution has no pgvector binary. Local auth/storage compatibility shims
were used, so this is partial PostgreSQL validation, not a complete Supabase
instance or hosted-database test. Supabase CLI local orchestration would
require Docker, which was not installed or used. No hosted Supabase project,
credential, public chain, or real funds were accessed. Migration 020 remains
proposal-only and is not in `supabase/migrations/`.

The application baseline is the supplied Git checkpoint `c6bdce6`. No changes
were made to migrations 001–019, marketplace screens, RAG/Gemini/YOLO/ML
modules, or application dependencies. Migration 020 remains proposal-only and
outside `supabase/migrations/`.

## Architecture findings

Findings below are based on the checked-in migrations and application routes;
they describe the repository implementation, not independently verified
hosted-database state.

| Evidence or lifecycle event | Existing authoritative source | Existing transaction boundary |
| --- | --- | --- |
| Product quality evidence | `product_quality_assessments` stores the original image SHA-256 and immutable assessment fields. Migration 016's `save_farmer_product` RPC owns product/assessment writes. B2 commits to the actual image digest and a canonical digest of the assessment; detections and image references remain private. | The RPC performs product and assessment changes; the B2 `AFTER INSERT OR UPDATE` trigger runs in that transaction. |
| Order-time quality baseline | `order_quality_evidence_snapshots` in migration 015 captures the original assessment when an `order_items` row is inserted. It preserves the original image digest and assessment even if current product quality later changes. | `order_items_capture_quality_evidence` and the B2 snapshot trigger execute within the order-creation transaction. |
| Order creation and supplier allocations | The latest `create_marketplace_order` definition is migration 011. It creates the order and items and updates stock within one PostgreSQL function call. Migration 013 creates one allocation row the first time a farmer's item is inserted. The B2 allocation trigger is deferred until transaction end so the evidence contains every item for that farmer. | One RPC transaction covers order creation, stock changes, all items/allocations, and deferred outbox insertion. |
| Order lifecycle and buyer delivery confirmation | Migration 013's `update_marketplace_order_status` locks the order, validates caller and transition, updates per-farmer allocations, writes `order_status_history`, and refreshes the order status. Delivery is the buyer-confirmed `delivered` transition after every supplier allocation is `shipped`; there is no separate delivery-confirmation table. | The RPC commits the allocation changes, history rows, and resulting order state together. |
| Physical consignment verification and rejection | Migration 015's `record_marketplace_consignment_verification` inserts immutable verification rows. Rejection appends `on_hold` and updates the allocation. `record_marketplace_consignment_resolution` appends `replacement_requested` or `resolved`. B2 records each verification/resolution UUID and exact resolution label; it does not describe `on_hold` or `replacement_requested` as resolved. | Verification and rejection-side resolution/allocation changes commit together. The HTTP route uploads private images separately and removes them if the RPC fails; object storage and PostgreSQL are not one atomic transaction. |
| Dispatch confirmation | Migration 016's `confirm_marketplace_dispatch_with_route` locks and validates the order and allocations, checks authoritative verification snapshots, persists an immutable route/stops snapshot, writes status history, and marks allocations/order shipped. B2 commits to the immutable route, allocation, and verification/resolution snapshots without copying their private contents on-chain. | Route preparation is outside the database transaction; the RPC revalidates and atomically persists the dispatch snapshot and shipment lifecycle changes. |

These RPCs and triggers are the event boundaries for future outbox insertion.
Outbox rows must be created inside the same database transaction as their
corresponding business event—not by a later API request or a best-effort
database trigger that runs after commit.

## Selected tools and versions

The blockchain workspace pins its own dependencies; the application
`package.json` remains unchanged.

| Tool | Version |
| --- | --- |
| Node.js used for validation | 24.15.0 |
| npm used for validation | 11.12.1 |
| Hardhat | 3.24.0 |
| Solidity compiler | 0.8.28 |
| ethers.js | 6.17.0 |
| `@nomicfoundation/hardhat-ethers` | 4.2.3 |
| `@nomicfoundation/hardhat-mocha` | 4.0.2 |
| Mocha | 12.0.3 |
| TypeScript | 5.9.3 |

The Solidity compiler was downloaded by Hardhat during the first compile.
There is no Docker or WSL dependency.

## Smart contract and evidence format

[`AgriBridgeTraceability.sol`](./blockchain/contracts/AgriBridgeTraceability.sol)
supports product-quality evidence, order creation, supplier allocation,
consignment verification, verification rejection/resolution, dispatch, and
delivery event types. An owner authorizes writers; the deployer is the initial
owner/writer for local development. Writers can append records but cannot
replace or delete them. Duplicate event IDs revert. Records and
`TraceEventAnchored` logs include event type, opaque subject reference,
related-event reference, evidence hash, timestamp, and writer. The lookup
function is `getTraceEvent`; `hasEvent` supports reconciliation. The bounded
`anchorOrderWithAllocations` call anchors an order and multiple supplier
allocations atomically on-chain.

[`evidence.ts`](./blockchain/src/evidence.ts) provides canonical JSON
serialization, SHA-256 hashing, deterministic event IDs, HMAC-derived opaque
references, and off-chain hash verification. Evidence requires a positive
`schema_version`; object keys are sorted, array order is preserved, values must
be plain JSON-compatible data, and non-finite numbers are rejected. Event IDs
are SHA-256 of a domain-separated canonical descriptor. The contract stores
only 32-byte identifiers/hashes—not the canonical payload.

Callers must construct explicit, reviewed evidence allowlists. Keep personal
information, contact details, exact GPS coordinates, photographs, raw order
rows, route snapshots, manual inspection notes, and detailed detection data
off-chain. Use HMAC-derived identifiers (with a server-only key) rather than
raw Supabase IDs. A public SHA-256 digest can still reveal equality or permit
guessing of low-entropy evidence; include a persisted random per-event salt in
the canonical evidence where appropriate. Preserve that salt and the exact
canonical evidence off-chain for verification. A salted payload remains
deterministic when the same payload and salt are recomputed.

[`chain.ts`](./blockchain/src/chain.ts) validates the expected chain ID, a
checksummed nonzero contract address, and deployed bytecode before use. The
local deployment script additionally refuses any chain ID other than 31337.

## Implemented files

- [`blockchain/package.json`](./blockchain/package.json) and
  [`blockchain/package-lock.json`](./blockchain/package-lock.json): isolated,
  pinned toolchain and local scripts.
- [`blockchain/hardhat.config.ts`](./blockchain/hardhat.config.ts): local
  Hardhat chain and `localhost` RPC target; no public network configuration.
- [`blockchain/contracts/AgriBridgeTraceability.sol`](./blockchain/contracts/AgriBridgeTraceability.sol):
  append-only traceability contract.
- [`blockchain/src/evidence.ts`](./blockchain/src/evidence.ts) and
  [`blockchain/src/chain.ts`](./blockchain/src/chain.ts): evidence and chain
  verification utilities.
- [`blockchain/scripts/deploy.ts`](./blockchain/scripts/deploy.ts): guarded
  local-only deployment.
- [`blockchain/test/traceability.test.ts`](./blockchain/test/traceability.test.ts)
  and [`blockchain/test/evidence.test.ts`](./blockchain/test/evidence.test.ts):
  local contract and evidence tests.
- [`blockchain/proposed-migration-020.sql`](./blockchain/proposed-migration-020.sql):
  proposal-only outbox schema, lifecycle triggers, claim/lease/retry RPCs,
  signer coordination, and authorization-checked metadata read RPC. It has
  not been copied to `supabase/migrations/` or applied.
- [`blockchain/src/outbox-worker.ts`](./blockchain/src/outbox-worker.ts):
  deterministic event identity, evidence-hash verification, writer and
  existing-event reconciliation, receipt/log checks, confirmation-depth
  enforcement, and safe retry/permanent-error classification.
- [`blockchain/scripts/process-outbox.ts`](./blockchain/scripts/process-outbox.ts):
  bounded explicit worker entry point. It requires loopback RPC, chain ID
  31337, a deployed contract, an authorized local writer, server-side
  credentials, and the proposed database RPCs.
- [`src/app/api/traceability/route.ts`](./src/app/api/traceability/route.ts):
  authenticated, read-only order/product metadata endpoint. Database
  ownership and role checks are in the proposed RPC; raw evidence is not
  returned.
- [`blockchain/test/outbox-worker.test.ts`](./blockchain/test/outbox-worker.test.ts):
  local Hardhat worker/contract integration tests, including reorg detection
  and parent-anchor checks.
- [`blockchain/test/postgres-b2.sql`](./blockchain/test/postgres-b2.sql) and
  [`blockchain/test/postgres-b2-security.sql`](./blockchain/test/postgres-b2-security.sql):
  real PostgreSQL lifecycle, evidence, rollback, permissions, isolation, lease,
  recovery, and FK behavior checks.
- [`blockchain/test/postgres-b2-worker.test.ts`](./blockchain/test/postgres-b2-worker.test.ts):
  opt-in actual PostgreSQL-to-local-Hardhat worker integration.
- [`blockchain/test/postgres-b2-bootstrap.sql`](./blockchain/test/postgres-b2-bootstrap.sql),
  [`blockchain/test/run-postgres-b2-validation.ps1`](./blockchain/test/run-postgres-b2-validation.ps1),
  and [`blockchain/scripts/postgres-b2-validation.ts`](./blockchain/scripts/postgres-b2-validation.ts):
  local-only partial-schema bootstrap, migration replay, SQL/TypeScript golden
  vectors, and concurrent enqueue/signer-lease checks.
- [`scripts/blockchain-migration.test.mjs`](./scripts/blockchain-migration.test.mjs):
  static checks for proposal-only status, lifecycle triggers, grants, privacy
  boundaries, and the read API.
- Root and blockchain `.env.example` files: local worker placeholders only;
  no credentials or private keys.

## Local validation commands and results

The local database harness is explicitly restricted to `127.0.0.1` and the
disposable database `agribridge_validation`. Example fresh setup (trust
authentication is for this isolated local validation cluster only):

```powershell
$pgBin = 'D:\postgresql-17.12-2-windows-x64-binaries\pgsql\bin'
$dataDir = "$env:TEMP\agribridge-pg-b2"
& "$pgBin\initdb.exe" -D $dataDir -U postgres --auth-local=trust --auth-host=trust
& "$pgBin\pg_ctl.exe" -D $dataDir -o "-h 127.0.0.1 -p 55432" -l "$dataDir\server.log" start
Set-Location D:\AgriBridge\AgriBridge
.\blockchain\test\run-postgres-b2-validation.ps1 -PostgresBin $pgBin -Port 55432 -Recreate
```

The runner bootstraps local-only Auth/Storage compatibility shims, replays
migrations 001–017 and 019, applies the latest proposal to this disposable
database, and runs the SQL lifecycle, authorization, lease, canonical-hash,
and concurrency checks. It intentionally skips migration 018: `vector` /
pgvector is not available in the installed PostgreSQL 17.12 distribution.
Thus, this command validates actual PostgreSQL semantics for the reproduced
schema, not a complete hosted Supabase environment. The installed Supabase
CLI's local stack also requires Docker and was not started. The installed
`initdb`, `pg_ctl`, `psql`, `pg_dump`, and `pg_restore` binaries were inspected.

The opt-in database-to-chain test uses an in-process Hardhat chain and local
PostgreSQL RPC adapter; it does not use Supabase REST or hosted credentials:

```powershell
$env:AGRIBRIDGE_PG_B2_INTEGRATION = '1'
Set-Location D:\AgriBridge\AgriBridge\blockchain
npx hardhat test test/postgres-b2-worker.test.ts
Remove-Item Env:AGRIBRIDGE_PG_B2_INTEGRATION
```

Stop the disposable server when finished:

```powershell
& "$pgBin\pg_ctl.exe" -D $dataDir stop -m fast
```

Validation completed:

- Actual local PostgreSQL 17.12: migrations 001–017 and 019 replayed; corrected
  proposal 020 applied locally. The lifecycle fixture passed order creation,
  order replay, stock-preserving rollback, multi-product/multi-supplier
  allocation, original quality and frozen order-time image/assessment
  commitments, repeated rejection/resolution/approval, private dispatch
  snapshot commitments, delivery, and transaction rollback.
- Actual PostgreSQL permissions/isolation: effective function grants checked
  (including default grants), unauthorized RPC calls and direct outbox DML
  rejected, buyer/farmer cross-ownership denied, own-order/product reads
  isolated, bounded cursor pagination checked, terminal evidence/deletion
  blocked, FK `ON DELETE SET NULL` preserved terminal rows, and only the
  controlled `TX_REVERTED` recovery path requeued without evidence changes.
  Recovery of an `RPC_UNAVAILABLE` failure was rejected; integrity conflicts
  remained unrecoverable.
- Actual PostgreSQL lease/retry checks: null/out-of-range claim arguments
  rejected, expired claims reclaimed, stale worker updates rejected, chain and
  contract identity pinned, submitted-event RPC failures stayed submitted with
  capped exponential backoff, submission and receipt-poll counters remained
  distinct, and service-role signer lease contention/stale release tested.
- Actual PostgreSQL error-code persistence: all **11** supported worker codes
  were passed through the failure RPC and read back from PostgreSQL; the table
  constraint rejected an unsupported code and the RPC explicitly rejected
  `NULL`.
- Actual PostgreSQL confirmation/reorg checks: initial confirmation left
  `reorg_detected_at` unset; ordinary reconciliation left it unset; a changed
  confirmation block recorded a reorg; and re-anchoring preserved the original
  reorg timestamp and chain identity.
- SQL/TypeScript canonical golden vectors passed for ordering, nulls, arrays,
  timestamps, and decimal quantities represented as canonical strings.
  **37 actual lifecycle outbox rows** were also compared; six concurrent
  duplicate enqueue calls returned one persisted event ID.
- Actual PostgreSQL-to-local-Hardhat test: **1 passing**. A broadcast with
  interrupted database persistence was reconciled by deterministic event ID;
  transaction hash and confirmation data persisted only after receipt/log
  validation; submitted receipt polling and a transient connectivity failure
  incremented only the receipt-poll counter; and 10 transient confirmed-event
  RPC failures preserved `confirmed` while incrementing only reconciliation
  attempts.
- Hardhat suite: **19 passing**, plus one opt-in PostgreSQL integration test
  skipped in the ordinary run (the opt-in test passed separately).
- TypeScript checks: root `npx tsc --noEmit` and blockchain
  `npx tsc --noEmit -p tsconfig.json` — **passed**.
- Targeted ESLint — **passed**. `npm run test:blockchain-migration` —
  **5 passing**. Application production build `npm run build` — **passed**
  during the accepted B2.1 baseline (not rerun for this SQL/worker correction).
- Focused application regressions: order SQL **7**, order lifecycle **13**,
  logistics **18**, and quality assessment **10** passing (**48 total**).

No hosted database was contacted or written, no production signer/key was
used, and no public/testnet deployment or real-funds transaction occurred.
The regression tests are application tests; the PostgreSQL validations above
are separate actual local database tests.

## Phase B2 lifecycle integration

The authoritative boundaries identified above are connected in the proposal
using `AFTER` triggers, so the business mutation and outbox insertion would
commit or roll back together when migration 020 is approved and applied:

| Triggered record/transition | Event emitted | Snapshot and idempotency |
| --- | --- | --- |
| Insert/update of `product_quality_assessments` in the `save_farmer_product` transaction | `product_quality_evidence` | Commits to the actual original `image_sha256` and a canonical SHA-256 of the assessment snapshot (counts, freshness, detections, model version, and assessed time). Evidence revision uses the authoritative assessment timestamp. |
| Insert of `order_quality_evidence_snapshots` during order-item creation | `product_quality_evidence` with `evidence_origin: order_time_snapshot` | Commits to the original order-time image digest and complete frozen assessment snapshot, never current mutable product data; keyed by order item and `order_time`. |
| Insert of `orders` in `create_marketplace_order` | `order_created` | One event per order, created timestamp, pending status. |
| Insert of each `order_supplier_allocations` record | `supplier_allocation` | A `DEFERRABLE INITIALLY DEFERRED` constraint trigger runs after all order items are inserted. It records actual item-row `line_count`, every product's opaque reference, decimal quantity string, unit, and frozen quality-snapshot digest; one event per order/farmer. |
| Insert of each `consignment_verifications` row in `record_marketplace_consignment_verification` | `consignment_verified` or `verification_rejected` | New verification UUIDs create distinct events; only decision, existing evidence digest, and verification timestamp are snapshotted. A rejection-side resolution is captured separately in the same transaction. |
| Insert of each `consignment_resolution_events` row in `record_marketplace_consignment_resolution` (including rejection-side resolution writes) | `verification_resolution` | Each immutable resolution row is distinct and stores its actual label (`on_hold`, `replacement_requested`, or `resolved`); only `resolved` denotes successful resolution. |
| First immutable `logistics_routes` dispatch snapshot in `confirm_marketplace_dispatch_with_route` | `dispatch_confirmed` | Commits to authoritative immutable `route_data`, complete order-item/allocation content, and verification/resolution evidence snapshots using three separate hashes; no route, address, coordinate, or inspection payload is copied into the event. |
| Transition of `orders.status` to `delivered` in `update_marketplace_order_status` | `delivery_confirmed` | Fires only on the actual transition; includes timestamp, item/supplier counts, and delivered state. |

`enqueue_traceability_event` generates an immutable UUID before insertion,
enforces unique source identity/revision, persists a random per-event salt,
sets evidence schema version 1, and hashes canonical JSON. A duplicate returns
the actual persisted event ID and compares evidence after excluding the
persisted salt; inconsistent reuse raises `TRACEABILITY_IDEMPOTENCY_CONFLICT`.
Concurrent calls were tested. Repeated verification attempts and every
resolution row remain distinct. Existing orders receive no backfill and no
fabricated historical blockchain anchors.

## Migration 020 design (proposal only)

[`blockchain/proposed-migration-020.sql`](./blockchain/proposed-migration-020.sql)
is an additive proposal against the schema established by migrations 001–019.
It remains outside `supabase/migrations/`. It was applied only to the
disposable local PostgreSQL validation database; it was not applied to hosted
Supabase. It defines:

- `blockchain_traceability_outbox`: immutable event ID/type/source revision,
  relevant business foreign keys, opaque subject and parent-event references,
  versioned JSON evidence snapshot/hash, separate submission and
receipt-poll and reconciliation counters, retry time, worker lease ID/expiry,
safe error code, chain ID, contract address, transaction hash, confirmation
block number/hash, submission/confirmation timestamps, and controlled
recovery count.
- A unique `(event_type, source_table, source_record_id, source_revision)`
  constraint; status/hash/lease/receipt checks; query and claim indexes; and
  foreign keys that may be nulled on business-record deletion without changing
  the evidence snapshot.
- `blockchain_traceability_entities`, which maps internal entity keys to
  random opaque references, plus a separate signer lease table.
- RLS enabled and direct table access revoked from `PUBLIC`, `anon`,
  `authenticated`, and `service_role`. Internal helpers are explicitly
  revoked from all four principals. Only required worker RPCs are granted to
  `service_role`; only the bounded ownership-checking read RPC is granted to
  `authenticated`. Effective grants were checked against role defaults.
- `FOR UPDATE SKIP LOCKED` bounded pending/submitted/confirmed claims, stale
  lease recovery, per-signer database lease coordination, separately counted
  submission/receipt-poll/confirmed-reconciliation attempts, capped exponential
  retry delays, terminal failure/integrity-conflict states, and a
  `TX_REVERTED`-only manual recovery allowlist that does not mutate evidence or
  chain identity.
- Parent-event readiness checks, immutable chain/contract identity after first
  submission, confirmed-state preservation during temporary outages, and
  explicit reorganization detection before re-anchoring.
- A metadata-only read result. It does not return `evidence_payload`, private
  inspection details, photographs, location data, or signer configuration.

Local PostgreSQL validation passed the trigger rollback and idempotency
scenarios, actual multi-supplier allocation snapshot, quality/verification/
dispatch/delivery event behavior, function ACL and role isolation checks,
terminal/FK behavior, lease/recovery cases, and SQL/TypeScript hash vectors.
RLS behavior is represented by PostgreSQL roles, local `auth.uid()`/`auth.role()`
shims, and the actual SECURITY DEFINER RPC. This does not substitute for a full
Supabase Auth/Storage/PostgREST deployment or hosted validation.

## Evidence schemas and canonical hashing

Each event payload has a versioned schema, event type, UTC microsecond
timestamp, and a persisted random salt. Event-specific allowlists are:

- Product quality: the actual original image SHA-256, integer
  detected/fresh/defective counts, nullable normalized freshness decimal
  string, model version, and SHA-256 of the full immutable assessment
  snapshot (including detections and assessment time). Raw image/detection
  details remain off-chain.
- Order-time quality: the original snapshot's image digest and full
  assessment-snapshot SHA-256 from `order_quality_evidence_snapshots`.
- Order/delivery: lifecycle status, timestamp, item count, and supplier count.
- Supplier allocation: actual line count and every item's opaque product
  reference, canonical decimal quantity string, unit, and frozen quality
  snapshot digest. Prices are omitted.
- Consignment verification: decision and the existing SHA-256 digest only.
- Resolution: exact resolution label and timestamp; `on_hold` and
  `replacement_requested` are not treated as successful resolution.
- Dispatch: separate commitments to full immutable route data, allocation
  rows, and verification/resolution evidence, plus timestamp/counts/status.
  Addresses, coordinates, route details, inspection details, and photos are
  not copied into the outbox evidence or onto the chain.

The TypeScript worker reuses B1's `canonicalizeEvidence`, `hashEvidence`,
`createDeterministicEventId`, and `deriveOpaqueReference`. Canonical JSON sorts
object keys, preserves array order, emits JSON `null`, and rejects unsupported
values/non-finite numbers. Database canonicalization sorts keys using the C
collation, preserves JSON array ordinality and nulls, and hashes UTF-8 bytes
with pgcrypto. Timestamps use fixed UTC microsecond strings. Decimal quantities
and percentages are canonical decimal strings (not floating-point JSON
numbers); counts and schema versions remain integers. SQL and TypeScript
golden vectors and all lifecycle outbox payloads matched in the local
PostgreSQL validation.

Blockchain identifiers are deterministic hashes of internal outbox IDs and
event types; subject references are HMAC-derived from random opaque entity
references. HMAC and signing keys are separate server-only values. Personal
information, GPS, photographs, contacts, prices, private inspection data,
assessment images, and route details remain off-chain and outside the
unrestricted API response.

## Worker operation and recovery

Run `npm run traceability:worker` only after a locally approved/test database
has the proposal applied and the local Hardhat node/contract are ready. The
worker is an explicitly invoked finite batch, not a scheduler. Configuration
is validated before any rows are claimed; only loopback HTTP RPC and chain ID
31337 are accepted. It validates contract address/bytecode/chain and that the
configured signer is an authorized contract writer. Batches are limited to
50, worker runtime to five minutes, and lease duration must exceed the runtime
budget with a safety margin.

For each claim, it verifies the saved evidence hash and schema, derives the
deterministic event and HMAC subject identifiers, resolves the parent event,
checks the contract for an existing anchor, then serializes signing through a
database lease shared by workers. It persists submission metadata only after
broadcast; on later claims it checks the canonical event/log and transaction
receipt, validates every anchored field and the receipt block, and requires the
configured confirmation depth before confirmation. Existing anchors with a
different hash/fields become `integrity_conflict`, never confirmed. Unknown
broadcast/persistence outcomes are retryable and reconciled by deterministic
event ID. The signer lease is retained until expiry after an uncertain
broadcast/persistence outcome to avoid another worker racing the signer nonce;
lease expiry bounds the lock. Expired event leases are reclaimable. Submission
and confirmed-event reconciliation counters are separate. Temporary
reconciliation errors preserve `confirmed`; a changed/missing confirmation
block is treated as an explicit reorg and returns the event to pending.
Initial confirmation and unchanged reconciliation do not record a reorg; the
first real reorg timestamp is retained through subsequent re-anchoring.
Submitted receipt polling has its own counter and capped exponential backoff;
transient RPC failures preserve `submitted`, and a missing receipt while a
transaction is awaiting confirmation is not recorded as a failure. Confirmed
checks are lower priority than pending submissions. The batch
reports claimed/processed counts and safe outcomes without logging credentials
or raw evidence.

No background scheduler or signer service was installed. The worker's
database/Hardhat path was exercised against the disposable PostgreSQL instance
and an in-process Hardhat chain. A separate unit test suite uses a memory
repository for focused worker error cases. The opt-in end-to-end test is not a
hosted Supabase REST/PostgREST test.

## Security, remaining work, and B3

The chain contains only hashes, opaque references, event metadata, timestamps,
and writer addresses. Event types, related-event links, timing, transaction
frequency, sender address, equality of evidence hashes, and stable opaque IDs
can still leak patterns. HMAC keys and transaction-signing keys must be managed
as separate server-only secrets. The local Hardhat accounts are disposable
development credentials. No wallets are required from farmers or buyers; there
are no payments, NFTs, or mandatory QR codes.

Remaining B2 validation: owner review and explicit approval are required before
deployment. Hosted Supabase still needs end-to-end validation of PostgREST RPC
permissions, actual hosted Auth role/JWT behavior, the deployed extension/
storage environment, and production operational monitoring. Migration 018's
pgvector objects were not part of this test database. No hosted database writes
have occurred.

After explicit owner approval only, the proposed hosted procedure is:

```powershell
# Verify the selected project and 001-019 hosted migration history first.
Set-Location D:\AgriBridge\AgriBridge
npx supabase login
npx supabase link --project-ref <owner-approved-project-ref>
npx supabase migration list --remote

# Only after reviewing/approving the exact file, place it in the migration chain.
Copy-Item .\blockchain\proposed-migration-020.sql `
  .\supabase\migrations\020_blockchain_traceability_outbox.sql
npx supabase db push --remote --dry-run --skip-vault
# Owner reviews dry-run output and takes the approved backup/change window.
npx supabase db push --remote --skip-vault
npx supabase migration list --remote
```

These are documentation-only commands and were not run against a linked or
hosted project. Authenticate and provide any database password only through
the owner's approved secure CLI/secret workflow, never source control,
command-history literals, or this report.

B3 public-testnet work requires separate owner approval and a documented
deployment plan: contract review/audit and deployment identity, controlled
owner/writer management and key rotation/revocation, a testnet-only signer
with no production funds, RPC/provider resilience, chain-specific finality and
reorg handling, monitoring/alerting and data retention, final privacy review,
and operator procedures. No public chain/testnet deployment or funding has
occurred.

## Phase B2.2 hosted validation

### Hosted identity and migration history

- The linked Supabase project is `AgriBridge`
  (`btcfpfmiyuwqkxltimin`) in `ap-southeast-1`; the database reports PostgreSQL
  17.12.0.002 and ACTIVE_HEALTHY.
- Remote migration history was read successfully: migrations `001` through
  `020` each have matching local and remote entries. Migration 020 remains
  outside `supabase/migrations/` locally and was not modified.
- Owner-confirmed deployment evidence was retained: migration 020 applied
  successfully, the initial outbox was empty, and the three blockchain
  traceability tables exist with RLS enabled.

### Hosted read-only catalog and PostgREST checks

- PostgREST OpenAPI exposed the `blockchain_traceability_entities`,
  `blockchain_traceability_outbox`, and
  `blockchain_traceability_signer_leases` table routes and the worker/read RPC
  routes.
- Service-role RPC `claim_blockchain_traceability_events({})` returned HTTP 200
  with an empty result, confirming hosted worker RPC availability with the
  empty initial outbox.
- Direct hosted reads of `blockchain_traceability_outbox` were rejected with
  HTTP 401/`42501`, confirming direct table access was not exposed by grants or
  RLS.
- Anonymous read RPC calls were non-successful; direct anonymous table reads
  returned HTTP 401/`42501`.
- Authenticated demo sign-ins succeeded for farmer, buyer, and admin.
- An own-product RPC read for the farmer and an own-scope product RPC read for
  the administrator returned HTTP 200. Cross-farmer and cross-buyer product
  reads returned HTTP 400 with PostgreSQL `P0001` and
  `TRACEABILITY_ACCESS_FORBIDDEN`.
- No hosted orders were present in the read-only catalog response, so buyer
  own-order RPC coverage and an owned-order/cross-account buyer comparison
  could not be executed without creating test records.
- Returned metadata contained no `evidence_payload` field and no raw
  image/route/location/detection/price/private-payload field.
- The hosted database URL was not present in the local environment, and Docker
  was unavailable, so direct hosted `psql`/schema-dump catalog enumeration
  could not be performed. The live PostgREST, migration-history, permission,
  authentication, and outbox checks above are actual hosted results; constraint,
  index, trigger, pgcrypto, and exact ACL details are limited to the deployed
  migration file and successful migration result until direct SQL catalog access
  is available.

### Hosted lifecycle and public-chain procedure

The existing hosted sign-off workflow can create clearly tagged retained test
records through the application and is gated by
`AGRIBRIDGE_APPROVE_NONPROD_WRITES=<project-ref>`. It must not run without
explicit owner approval for hosted writes. The approved test scope must cover
product quality evidence, order creation, multiple supplier allocations,
order-time quality snapshots, consignment rejection/resolution/approval,
dispatch, and buyer delivery. Existing real orders, products, inventory, and
accounts must not be modified.

Rollback-only SQL validation is preferred where feasible. Committed API tests
must use a unique `SIGNOFF-` tag and clearly identified synthetic/retained test
records. Evidence hashes must match canonical payload hashes, duplicate source
identity/revision must return the existing event ID, and the lifecycle must
generate exactly the intended outbox events.

Hosted outbox events must not be submitted to the disposable local Hardhat
chain: that would pin immutable hosted chain/contract identity to ephemeral
chain 31337 and would make the records unsuitable for later public-testnet
anchoring. Local PostgreSQL-to-Hardhat integration remains the correct
procedure for local-chain validation. Public anchoring remains deferred until
owner approval of a target chain, contract deployment, signer/key management,
finality/reorg policy, monitoring, and backup/recovery procedures.

### B2.2 local and integration validation

- Root TypeScript check: passed.
- Blockchain workspace TypeScript check: passed.
- Targeted lint for traceability/API/worker/tests: passed.
- Migration static regressions: 5 passed.
- Marketplace regressions: 11 passed.
- RAG/document extraction regressions: 12 passed.
- YOLO quality-assessment regressions: 10 passed.
- Next.js 16 production build: passed.
- Existing marketplace, RAG, Gemini/RAG, and YOLO quality integrations
  remained in their current working state; no hosted writes or module redesign
  were performed.

### B2.2 readiness decision

**Read-only hosted B2.2 validation: PASS.**

**Hosted lifecycle committed API validation: PASS.**

Owner-approved committed tagged API validation was completed without public
chain anchoring. The retained test tag was
`SIGNOFF-20261205053722-f621541c`. Retained IDs were:

- Product: `1e90e5c6-8dcd-46d3-8a06-099f16018ad4`
- Order: `b76437b8-0a72-44cc-aa12-6bb1cae784a3`
- Order item: `87c41893-f883-4ed5-b97a86359c5c`
- Verification: `6ecdb8a6-0f48-44aa-893e-16c13d42e616`
- Route: `811e1133-0b69-453a-844e-a8f90457069d`

The workflow passed farmer product creation/editing, buyer marketplace and
matching visibility, order creation and stock deduction, order-time evidence
retention, readiness transitions, verification enforcement, API-level
simulated consignment approval, private evidence retrieval, dispatch, historical
route retrieval, and buyer delivery. The buyer traceability RPC returned 5
metadata rows for the order and identified `order_created`,
`supplier_allocation`, `consignment_verified`, `dispatch_confirmed`, and
`delivery_confirmed`; no raw evidence/private payload fields were returned.
The hosted direct `orders?id=...&select=id,status,buyer_id` probe was denied
by a column/table grant, while direct `select=id&limit=100` later returned 6
orders, including the retained tagged order.

This committed flow exercised one supplier, approved verification, dispatch,
and delivery. Rejection and resolution scenarios remain prepared in the
rollback-only SQL script but were not executed by this one-supplier API flow.
No rollback-only SQL was run because the hosted database URL was not available
to the agent. The owner can execute
[`hosted-b2.2-lifecycle.sql`](./blockchain/test/hosted-b2.2-lifecycle.sql)
directly in the SQL Editor if the existing synthetic/multi-supplier
rejection/resolution coverage is required.

No public blockchain chain, contract, signer, or hosted worker was activated.

## Phase B2.2/B3 preparation — final hosted readiness

### Consolidated hosted catalog SQL

[`blockchain/test/hosted-b2.2-catalog.sql`](./blockchain/test/hosted-b2.2-catalog.sql)
is a read-only SQL Editor script. It uses `BEGIN`,
`SET LOCAL TRANSACTION READ ONLY`, and `ROLLBACK`; it does not require the
hosted database URL or database credentials. It reports migration 020 presence,
the three blockchain tables and RLS settings, lifecycle triggers and trigger
enabled states, table constraints and indexes, table/column/function privileges,
RPC ownership/security/search-path configuration, effective role execute
rights, pgcrypto, and relevant RLS policies.

The script returns no secrets and creates no records. Run it directly from the
Supabase SQL Editor only after selecting project
`btcfpfmiyuwqkxltimin`.

### Zero visible hosted buyer orders

The hosted service-role catalog read returned `orderCount: 0`; a separate
authenticated buyer profile existed. This proves the hosted `orders` table was
empty in the read performed, not a buyer-only RLS filtering result: service-role
access bypasses the buyer RLS view and still observed zero rows. A selected buyer
owns no orders is therefore also true, because there are no visible hosted
orders at all. No reset, reseed, or record modification was performed.

Buyer own-order RPC coverage remains pending controlled test-data creation.
Later direct SQL Editor results should be used only to confirm the table is still
empty or to count rows by buyer if test records are approved.

### Rollback-only hosted lifecycle SQL

[`blockchain/test/hosted-b2.2-lifecycle.sql`](./blockchain/test/hosted-b2.2-lifecycle.sql)
uses a single `BEGIN` and ends with `ROLLBACK`. It uses only synthetic
`B2.2-SIGNOFF-` data and existing demo identities/profiles. It prepares checks
for product quality evidence, order-time quality snapshots, order creation,
two-farmer supplier allocations, rejected and approved consignments,
replacement resolution, dispatch, buyer delivery, canonical SHA-256 consistency,
transactional outbox generation, duplicate source identity/revision prevention,
and farmer/buyer/admin traceability isolation.

The script explicitly fires the deferred allocation trigger with
`SET CONSTRAINTS ALL IMMEDIATE`. All created products, assessments, orders,
items, allocations, verifications, resolutions, route snapshots, and outbox
rows are rolled back. No public-chain identity is written.

The script is not a substitute for owner-approved committed API testing if a
real browser/API sequence is required. The existing hosted sign-off workflow
requires `AGRIBRIDGE_APPROVE_NONPROD_WRITES=btcfpfmiyuwqkxltimin` and can use
unique retained `SIGNOFF-` records, but it must receive separate explicit
owner approval before execution.

### B3 Sepolia preparation

The existing Solidity contract and evidence model were preserved. Public
testnet support was added as a separate configuration, with no public
deployment or signing performed.

- [`blockchain/hardhat.config.ts`](./blockchain/hardhat.config.ts): retains
  local chain 31337 and adds Sepolia chain 11155111.
- [`blockchain/scripts/deploy-testnet.ts`](./blockchain/scripts/deploy-testnet.ts):
  refuses execution unless `TRACEABILITY_NETWORK_PROFILE=sepolia`,
  `AGRIBRIDGE_APPROVE_SEPOLIA_DEPLOYMENT=btcfpfmiyuwqkxltimin`,
  HTTPS RPC, and a 32-byte testnet private key are configured. It requires
  exactly one signer and validates the actual chain/contract code.
- [`blockchain/scripts/process-outbox.ts`](./blockchain/scripts/process-outbox.ts):
  supports explicit `local` or `sepolia` profiles. Sepolia requires the exact
  hosted project URL, chain 11155111, HTTPS RPC without embedded credentials,
  the Sepolia hosted activation marker, and at least two confirmation depths.
  Local mode remains restricted to loopback RPC and chain 31337.
- [`blockchain/package.json`](./blockchain/package.json): adds the
  `deploy:sepolia` script only.

The public-node probe `https://ethereum-sepolia-rpc.publicnode.com` returned
chain ID `0xaa36a7` (`11155111`) on 2026-12-05. It is a reachability result,
not an owner-approved production RPC. The dedicated testnet deployment script
was run without approval and rejected deployment with its explicit safety
error. Blockchain TypeScript and lint passed; the production build passed.

### Owner-side Sepolia setup

Use a dedicated testnet-only wallet and a server-side secret manager or local
PowerShell process environment. Never use a production key or place a key in
`.env.local`, `.env.example`, source control, command history, or chat.

```powershell
$env:TRACEABILITY_NETWORK_PROFILE = 'sepolia'
$env:TRACEABILITY_RPC_URL = '<approved-HTTPS-Sepolia-RPC>'
$env:TRACEABILITY_CHAIN_ID = '11155111'
$env:TRACEABILITY_SIGNER_PRIVATE_KEY = '<dedicated-testnet-private-key>'
$env:TRACEABILITY_REFERENCE_HMAC_KEY = '<existing-server-reference-HMAC-key>'
$env:NEXT_PUBLIC_SUPABASE_URL = 'https://btcfpfmiyuwqkxltimin.supabase.co'
$env:SUPABASE_SERVICE_ROLE_KEY = '<existing-server-service-role-key>'
$env:TRACEABILITY_TESTNET_HOSTED_ACTIVATION = 'btcfpfmiyuwqkxltimin'
$env:TRACEABILITY_CONTRACT_ADDRESS = ''
$env:TRACEABILITY_CONFIRMATIONS = '2'
$env:TRACEABILITY_BATCH_SIZE = '1'
$env:TRACEABILITY_LEASE_SECONDS = '120'
$env:TRACEABILITY_DEPLOYMENT_BLOCK = '0'
$env:TRACEABILITY_RUN_TIMEOUT_MS = '60000'
```

After owner approval to spend testnet funds:

```powershell
$env:AGRIBRIDGE_APPROVE_SEPOLIA_DEPLOYMENT = 'btcfpfmiyuwqkxltimin'
Set-Location D:\AgriBridge\AgriBridge\blockchain
npm run deploy:sepolia
```

Record only the returned contract address and deployment block; do not print
the private key or RPC credential. Set
`TRACEABILITY_CONTRACT_ADDRESS=<deployed-address>` and verify:

```powershell
$env:TRACEABILITY_DEPLOYMENT_BLOCK = '<verified-deployment-block>'
npx hardhat test
npx tsc --noEmit -p tsconfig.json
```

Before bounded hosted worker activation, leave an initially empty or
owner-approved test event set. Run only one event and one worker batch:

```powershell
$env:TRACEABILITY_BATCH_SIZE = '1'
npm run worker:outbox
```

The worker is bounded to one batch, confirms only after at least two
confirmations, validates deployed bytecode/chain/contract/writer, retains
submission/reconciliation/lease integrity protections, and fails closed if
activation, project, RPC, chain, confirmation, or contract configuration is
invalid. Hosted activation and public-chain deployment remain separate owner
approval gates.
