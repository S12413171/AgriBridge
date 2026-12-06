# Physical Verification Final Report

## Final corrections

### Migration 021 — dispatch and route snapshot

- Preserved the `route_stops` INSERT column/value correction, including `verification_point_id`.
- Dispatch now requires a route verification stop to reference an active point assigned to the authenticated dispatcher, with the registered name and coordinates. The saved stop name also falls back to the verification-point name.
- Pickup product validation uses each immutable order-time product-name snapshot and fails closed if the snapshot or its name is missing. This keeps dispatch comparisons stable after catalog renames.
- The database already enforces mandatory physical approvals in `orders_require_verified_consignments` (migration 015): on a status change to shipped it requires a latest `approved` verification for every item, checks the authoritative verification snapshot, and validates registered-point ownership, activity, recorded coordinates/GPS radius, and the route-point reference. That trigger is unchanged and remains effective for direct authenticated dispatch RPC calls; no duplicate check was added to the function.
- Farmgate verifications remain valid without a registered point. Existing immutable dispatch-route and route-stop triggers remain in place.

### Migration 022 — evidence and immutable product identity

- Restored the migration-016 behavior that snapshots `products.image_url` and `products.image_sha256` (falling back to the original quality assessment image digest), alongside the complete original quality-assessment JSON. The new order-time product-name snapshot is additive.
- The existing canonical blockchain evidence/outbox triggers are unchanged. Legacy backfill only adds snapshot name/source; no outbox rows or evidence hashes changed in the local before/after comparison.
- Legacy names are explicitly marked `legacy_catalog_backfill`, since the original order-time name cannot be reconstructed if the catalog was already renamed. Such identities require administrator confirmation.
- Product-name snapshot immutability, missing-snapshot failure, service-role-only verification recording, mismatch rejection, manual confirmation for uncertain results, and server-side proof/image/order/allocation checks remain enforced.

## Actual isolated PostgreSQL validation

Executed migrations 001–017 and 019–022 in the disposable local `agribridge_physical_validation` database using the existing PostgreSQL 17 binaries and `blockchain/test` Supabase-compatibility bootstrap. Hosted Supabase was not contacted. The regression script rolls back its test transactions.

`blockchain/test/physical-verification-pending-migrations.sql` passed **22 assertions**, including:

- Post-migration order creation preserves original image URL, SHA256, quality assessment, and an `order_time` product name after catalog rename.
- Legacy backfill preserves pre-migration image/evidence data and existing blockchain outbox event IDs/hashes without generating events.
- Product-name snapshot mutation is rejected; absent snapshots fail dispatch validation.
- A reliable mismatch cannot be approved; a matched identity is accepted with required legacy manual confirmation; uncertain identity is rejected without manual confirmation and accepted with it.
- The verification recorder cannot be called by `authenticated`; farmgate verification remains supported.
- Direct authenticated dispatch RPC attempts fail before approvals, after a rejection without resolution, and with only one of two items approved.
- Unauthorized and coordinate-mismatched verification points fail; a fully approved route dispatches and saves `verification_point_id`.
- Historical route retrieval returns the saved verification data, and a dispatch snapshot update is rejected.

Database fixtures and evidence are synthetic; this does not use real image storage or model inference.

## Focused application validation

| Check | Result |
|---|---:|
| `npm run test:physical-verification` | 6 passed |
| `npm run test:quality-assessment` | 13 passed |
| `npm run test:logistics` | 21 passed |
| `npm run test:order-lifecycle` | 13 passed |
| `npm run test:blockchain-migration` | 6 passed |
| **Focused application tests** | **59 passed** |
| `npx tsc --noEmit` | Passed |
| Targeted ESLint on seven physical-verification TypeScript files | Passed |
| `npm run build` | Passed |

The physical-verification unit tests cover proof binding to the exact image/order/allocation and proof freshness, as well as API-side rejection of client-supplied identity claims.

## Limitations and safeguards

- Migration 018 was skipped because `pgvector` is unavailable in the local PostgreSQL installation. The existing all-purpose B2 runner also tries to apply the obsolete `blockchain/proposed-migration-020.sql` after numbered migration 020, causing a duplicate-table error; the focused runner applies numbered migrations and avoids that proposal.
- PostgreSQL role/JWT claims were simulated locally. This is not a hosted Supabase or authenticated-browser/GPS test.
- The legacy backfill uses current catalog names and cannot recover historical names that were never stored. Manual administrator confirmation is required for these records.
- No migration was applied to hosted Supabase; no hosted records were modified. No blockchain worker/scheduler was run or activated, and no contract or model was changed.
- Existing model limitations remain: confidence is not a calibrated probability, and image classification does not establish physical identity, quantity, food safety, or whole-consignment quality.
