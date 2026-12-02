# AgriBridge Final Runtime Validation Report

**Generated:** 2026-12-02  
**Target:** `D:\AgriBridge\AgriBridge`

## Summary and Verdict

**Overall: READY for core marketplace sign-off.** The owner confirms the final
read-only PostgreSQL verification passed: migrations 001–017 are applied, the
deployed route RPC metadata and execution permissions match the intended
security configuration, and the simulated cross-buyer check denied access.
Live application checks also confirm historical-route retrieval for the
retained delivered order by its buyer and an administrator, while farmer and
anonymous requests are denied. The saved route snapshot remained unchanged.
Demo account recovery, representative YOLO evaluation, and documented
production limitations remain follow-up items, not blockers to the verified
core marketplace workflows.

The raw terminal transcript was not attached in the visible chat; the final
database results below reflect the owner's explicit confirmation.

The approved workflow created one uniquely tagged product and order and
retained them. No database reset or other existing-record changes occurred.

## Changed Files

Changed for this route-history correction:

- [supabase/migrations/017_secure_dispatch_route_history.sql](./supabase/migrations/017_secure_dispatch_route_history.sql) — authorization-bound route snapshot RPC; owner reports applied.
- [src/app/api/ai/route-optimization/route.ts](./src/app/api/ai/route-optimization/route.ts) — reads snapshots through the new RPC.
- [scripts/order-lifecycle.test.mjs](./scripts/order-lifecycle.test.mjs) — route snapshot authorization regression.
- [scripts/verify-hosted-016-readonly.sql](./scripts/verify-hosted-016-readonly.sql) — includes route-table policies/grants, deployed RPC metadata, and a read-only simulated buyer2 denial check.
- [FINAL_CORE_VALIDATION_REPORT.md](./FINAL_CORE_VALIDATION_REPORT.md) — this report.

[scripts/hosted-signoff-workflow.mjs](./scripts/hosted-signoff-workflow.mjs) was
added during the prior hosted-workflow continuation and was not changed for
this correction.

Previously committed pre-migration corrections remain in `57ae9f7` and were
not changed here: migration 016, demo auth seed, inventory API, compatibility
tests, and historical-image evidence documentation. Migrations 001–016 remain
unchanged. Migration 017 was applied by the owner; no migration was applied by
the assistant during this continuation.

## Automated Validation

Retained results from the prior validation; these were not rerun or
double-counted:

| Check | Result |
|---|---|
| TypeScript | PASS, `npx tsc --noEmit` |
| ESLint | PASS, `npm run lint` |
| Production build | PASS, `npm run build`; Next.js 16.3.5/Turbopack, 45 static pages |
| Node regression tests | 71 passed, 0 failed |
| Python tests | 25 passed, 0 failed: YOLO 16, demand forecasting 4, routing 5 |

Continuation-specific checks:

| Check | Result |
|---|---|
| Focused order lifecycle and compatibility tests | PASS, 17 passed, 0 failed; a subset of the prior Node tests |
| TypeScript | PASS, `npx tsc --noEmit` |
| ESLint | PASS, route API and test files |
| Production build | PASS, `npm run build`; Next.js 16.3.5/Turbopack, 45 static pages |

## Hosted Business Workflow

Executed against the owner-approved development project with existing
`farmer1@demo.com`, `buyer1@demo.com`, and `admin@demo.com`. The script only
targets the local application and checks the exact project reference before
proceeding.

| Stage | Actual result |
|---|---|
| Authentication and profile prerequisites | Farmer, buyer, and admin sign-in succeeded; farmer verified with pickup coordinates; buyer has delivery coordinates. No active verification points existed, so none were created or changed. |
| Product and image | Created and persisted one Carrots listing with uploaded image; edited price and stock; buyer marketplace and supplier matching both found it. |
| Order | Created order `e6f27003-05bf-4615-818e-5577e34c901a` for 2 kg from product `1fa880ee-ec34-43f8-b7e0-c2e914a22ed5`; persisted order item `74cf4912-aaa4-42ad-8ed5-fb631829278f`; stock went from 20 to 18. The order-time evidence snapshot retained the original image URL. |
| Image retention | Replaced the current listing image after order creation; the original public object remained HTTP 200 and the historical snapshot URL remained unchanged. Farmer deletion of the ordered product was rejected with HTTP 409. |
| Farmer progression | Persisted pending → confirmed → processing → ready-for-pickup; allocation readback confirmed readiness. |
| Enforcement | Dispatch before verification and with 1 kg capacity each returned HTTP 409. After verification, the 2 kg route reported `within_capacity`. |
| Verification | Admin submitted manual Carrots verification using farmer-pickup coordinates and synthetic image/evidence. This was an **API-level simulation only**; no real-world physical inspection occurred. Buyer retrieved the verification and private signed evidence; the signed image returned HTTP 200. |
| Dispatch and delivery | Admin dispatch persisted order status `shipped`. Buyer delivery confirmation then persisted order and allocation status `delivered`. |
| Historical route readback (before migration 017) | The buyer historical-route API returned HTTP 500 after dispatch and delivery; root cause and correction are described below. |

All created records and uploaded images are retained. The first harness
attempt created only the tagged product before detecting a request-shape issue;
the corrected workflow resumed that same product rather than creating a
duplicate. No cleanup or deletion of historical data was performed.

## Post-Migration Route Verification

Using the local application configured for the approved Supabase project and
the retained order `e6f27003-05bf-4615-818e-5577e34c901a` (no new records or
writes):

| Check | Actual result |
|---|---|
| Owning buyer endpoint | HTTP 200, `historical: true`; response stops exactly matched the saved RPC snapshot: pickup then delivery. |
| Administrator endpoint | HTTP 200, `historical: true`; returned stops matched the same saved snapshot. |
| Farmer endpoint | HTTP 403; denied. |
| Anonymous endpoint | HTTP 401; denied. |
| Snapshot immutability during reads | SHA-256 of the RPC snapshot before and after repeated buyer/API reads was identical. |
| Unrelated buyer | The read-only PostgreSQL verifier's simulated buyer2 authorization check passed; the unrelated buyer was denied access to the retained route snapshot. Buyer2's password was not reset. |
| Live RPC deployment metadata | Final PostgreSQL verification passed: function owner `postgres`, `SECURITY DEFINER`, fixed `search_path=pg_catalog, public, auth, pg_temp`, execute allowed to `authenticated` and denied to `PUBLIC`, `anon`, and `service_role`. |

## PostgreSQL Evidence and Root Cause

The final owner-reported `psql` verification completed on PostgreSQL 17.12 in a
read-only transaction and ended with `COMMIT`. Migration ledger versions
001–017 are applied. The auth-user provisioning trigger is present. Relevant
security-definer functions are owned by `postgres`; dispatch, identity, and
route-context execute grants match the inspected output. All 76 listed
constraints are validated, including both image digest format checks. The
deployed `get_marketplace_dispatch_route_snapshot(UUID)` is owned by
`postgres`, is `SECURITY DEFINER`, and has
`search_path=pg_catalog, public, auth, pg_temp`. Execution is allowed to
`authenticated` and denied to `PUBLIC`, `anon`, and `service_role`. The
simulated buyer2 request was denied with the expected order-not-found result.
No database changes were made by the verification.

The route-history 500 is a real permission defect, separate from the earlier
service-role `orders`/`order_items` 403s:

1. The buyer-facing endpoint authorizes the order with its authenticated
   `orders` projection, then directly selects `logistics_routes`.
2. The inherited buyer/farmer route RLS policy expressions query profile
   `user_id` columns that are intentionally not granted to `authenticated`
   (migration 008 grants limited farmer/buyer columns). The authenticated route
   read consequently fails with SQLSTATE `42501`, including
   `permission denied for table farmers`.
3. Migration 014 grants route snapshot columns to `authenticated`, but does
   not remove/fix those policy dependencies. The `service_role` has no
   `logistics_routes` SELECT grant either, so swapping to the service client is
   not a safe or working fix.

The earlier service-role `orders` and `order_items` HTTP 403s were broad
projections that requested columns outside explicit grants; actual application
projections and hosted buyer reads succeeded. Those grants remain unchanged.

Migration 017 adds a `SECURITY DEFINER` JSONB read function with fixed
`search_path`, explicit `buyer`/`admin` role enforcement, buyer-to-order
ownership validation, shipped/delivered status validation, and a
`dispatch_snapshot IS TRUE` filter. It returns only route data, confirmation
time, and capacity. Execute is revoked from `PUBLIC`, `anon`, and
`service_role`, and granted only to `authenticated`. No table SELECT grant or
RLS policy is broadened. The API now calls this function after its existing
authenticated order check.

The SQL verifier includes `logistics_routes` policies/grants, deployed
function metadata, and the read-only simulated buyer2 identity check against
the retained route. The final owner-reported execution passed. Combined with
the live API checks, the historical-route database and authorization
validation is complete.

## Demo Accounts

- Authentication succeeded for farmer1, buyer1, and admin.
- Exactly these three accounts failed sign-in with `invalid_credentials`:
  `farmer2@demo.com`, `farmer3@demo.com`, and `buyer2@demo.com`.
- Their Auth users exist, email is confirmed, Auth/profile IDs and roles match,
  and profile verification is present. No passwords were reset.
- The seed script reads process environment variables rather than `.env.local`
  and updates existing demo-user passwords. The configured shared password
  does not meet the seed script's 12-character minimum. Do not run that script
  for diagnosis; any credential repair must be owner-approved and scoped only
  to the three affected accounts.
- Safe owner-only repair: in Supabase Dashboard → Authentication → Users,
  individually set a new strong, test-only password for **only**
  `farmer2@demo.com`, `farmer3@demo.com`, and `buyer2@demo.com`. Do not change
  their email, confirmation, Auth IDs, app metadata, or public profiles. Do
  not run `scripts/seed-demo-auth.mjs`, because it changes credentials for all
  six accounts. Keep the new password in the owner’s password manager and
  update only the private local test configuration; verify each account by
  signing in individually. No resets were performed in this work.

## Historical Images and Privacy

- Product images remain in the **public** `agribridge-products` bucket. This
  validation confirms historical order evidence survives image replacement
  and ordinary farmer deletion is blocked for ordered products; it does not
  make product images private.
- Private consignment evidence storage and authorized signed retrieval worked
  for the tested verification. Missing legacy evidence remains honestly
  unavailable; no historical image was fabricated. The public product-bucket
  limitation remains documented in
  [historical-product-image-evidence.md](./docs/historical-product-image-evidence.md).

## YOLO Model

The existing model and weights were not modified. The previous five-file
qualitative probe found zero detections on brinjal and potatoes, overlapping
fresh/defective onion detections, and four detections on tomatoes labeled
mostly Capsicum plus one defective Onion, with no Tomato. Cabbage is
unsupported. The runtime mapping has 14 classes; defaults are confidence 0.25
and image size 640. These samples lack verified ground-truth boxes and no
held-out labeled set was available, so no detection metrics or classification
accuracy can be claimed. Representative human-labeled evaluation is still
needed before operational reliance; no retraining was performed.

## Remaining Follow-Up Items and Production Limitations

1. **Demo credentials:** if the owner chooses to restore these test accounts,
   use Supabase Dashboard → Authentication → Users to reset only
   `farmer2@demo.com`, `farmer3@demo.com`, and `buyer2@demo.com`, individually.
   Do not run `scripts/seed-demo-auth.mjs`: it changes all six accounts. Keep
   the generated password private, preserve each account's ID/metadata/profile,
   and verify only those three sign-ins. No resets were performed.
2. **Representative YOLO evaluation:** use a human-labelled held-out set
   across supported vegetable classes before relying on model quality. No
   metrics are claimed and no retraining was performed.
3. **Production limitations:** product images remain in a public bucket;
   private consignment evidence retrieval passed. These limitations are
   documented and are not changed by the route-history correction.

```text
environment:
  docker: UNAVAILABLE — not required for hosted checks
  node: AVAILABLE — v24.15.0
  playwright: AVAILABLE — previous marketplace browser smoke check
  postgres: PASS — 17.12; migrations 001–017, RPC metadata/permissions, simulated cross-buyer denial; read-only transaction committed
startup: PASS — local Next.js application and YOLO service were reachable
integration: PASS — prior 96 tests retained; 17 focused tests pass (subset, not additive); TypeScript, ESLint, production build pass
e2e: PASS for verified core workflows — retained hosted lifecycle; buyer/admin historical-route reads pass; farmer, anonymous, and simulated unrelated-buyer access denied; saved snapshot unchanged
overall: READY — core database and historical-route validation complete; demo account recovery, representative YOLO evaluation, and documented production limitations remain follow-up items
```
