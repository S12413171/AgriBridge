# MULTI-01 Implementation Report

## Scope and constraints

This implementation extends the existing AgriBridge marketplace rather than replacing its architecture. It preserves the existing Supabase RPC order path, account-scoped drafts, farmer allocation lifecycle, physical verification, route snapshots, dispatch safeguards, and blockchain outbox design.

No hosted database records were created or modified. No database migration was applied. No commit, push, deployment, model-weight change, or unrelated feature change was performed.

## Existing implementation findings

### Confirmed working before this change

- `/buyer/matching` loaded live inventory from `/api/inventory`.
- `/api/matching/find-suppliers` authenticated verified buyers and queried active products from Supabase.
- Supplier matching normalized commodity/unit values and supported live stock, quality, price, and optional Haversine distance constraints.
- `create_marketplace_order` used server-side listing prices, row locks, stock checks, MOQ checks, and idempotency.
- Orders created one `order_items` row per listing and one supplier allocation per farmer.
- Farmer order APIs scoped order history to the authenticated farmer's allocations.
- Physical verification was required independently for each order item and blocked dispatch until every allocation was approved.
- Dispatch used immutable route and verification snapshots and supported multi-supplier pickup routes.
- Blockchain traceability was driven by database outbox events, including supplier allocation events.
- FIX-01 account-scoped procurement drafts restored criteria and location state.

### Confirmed gaps and incorrect behavior

- The matching engine allocated the full available quantity from every selected listing rather than a quantity sized to the requested demand.
- The greedy allocation did not reliably respect MOQ combinations and could produce infeasible partial allocations.
- The UI used `available_quantity` as though it were the allocated quantity.
- The order request could submit a single supplier's full stock even when the buyer requested less.
- Variety and procurement strategy were not represented in the matching contract.
- The UI had no buyer-controlled quantity adjustment or supplier removal/addition.
- The UI did not expose requested, allocated, remaining, weighted-average, or fulfilment values consistently.
- The UI described the result as "optimal" without clearly identifying it as a heuristic.
- Haversine distance was shown without consistently identifying it as straight-line distance.
- Logistics charges were not available and should not have been inferred or fabricated.
- The reusable marketplace matching result could submit full stock instead of its allocated quantity.

## Implemented matching and allocation behavior

### Eligibility

The matching engine now requires:

- Exact normalized commodity and unit compatibility.
- Optional exact variety compatibility.
- Active listings with positive stock.
- Stock at or above the effective minimum order quantity.
- Positive valid MOQ.
- Optional maximum unit price.
- Optional requested quality grade.
- Optional maximum Haversine distance with valid buyer and supplier coordinates.

### Allocation

The engine keeps `available_quantity` as live stock and adds `allocated_quantity` as the buyer's requested allocation.

For candidate counts up to 12, it evaluates deterministic subsets and chooses a feasible allocation according to the selected strategy. The allocation within each subset is assigned greedily by that strategy, so this is not an exhaustive allocation optimization. For larger candidate pools it uses a deterministic sorted fallback. The implementation does not claim a global optimum.

Allocation quantities are whole units because the existing order RPC and order API require whole-number quantities. Where a listing's MOQ is fractional, the effective minimum used by the allocation engine is rounded up to the next whole unit.

The engine:

- Never allocates above live stock.
- Never allocates below MOQ.
- Prevents duplicate listing allocation through a product-ID keyed selection.
- Uses the actual listing unit price to calculate subtotal.
- Calculates weighted average price from allocated quantities.
- Reports exact partial fulfilment and remaining quantity.
- Rejects complete-order submission when quantity, MOQ, stock, or total-demand validation fails.

### Strategy behavior

- `balanced`: prioritizes a combination of match score and produce cost while retaining deterministic tie-breaking.
- `lowest_cost`: prioritizes lower listing unit price.
- `nearest`: prioritizes lower Haversine straight-line distance.
- `fewest_suppliers`: evaluates supplier subsets from one supplier upward and selects the smallest feasible supplier count.

These strategies are heuristics. The UI explicitly identifies the recommendation method as deterministic heuristic rather than globally optimal.
The `nearest` strategy only changes the recommendation when valid buyer and supplier coordinates are available; without coordinates it falls back to deterministic tie-breaking.

## Buyer UI changes

### Procurement requirements

- Added variety selection.
- Added procurement strategy selection.
- Preserved commodity, unit, quantity, quality, maximum price, maximum distance, and delivery-location controls.
- Kept the existing AgriBridge visual language and responsive layout.

### Procurement summary

The summary now displays:

- Requested quantity.
- Allocated quantity.
- Remaining quantity.
- Selected supplier count.
- Produce subtotal.
- Weighted average unit price.
- Fulfilment percentage.

Logistics charges are explicitly shown as unavailable because no legitimate route quote or transport calculation exists. The order total is therefore produce cost only.

### Supplier allocation cards

Each selected allocation now displays:

- Supplier identity.
- Commodity and variety.
- Live available stock.
- Editable allocated quantity.
- MOQ.
- Listing unit price.
- Allocation subtotal.
- Quality grade.
- Quality-evidence availability.
- Haversine straight-line distance and method.
- Match rationale.
- Supplier removal control.

Reserve candidates can be added, with allocation quantities recalculated immediately.

### Allocation visualization

The existing segmented quantity visualization now uses actual allocated quantities, not live stock. Its labels and percentages update after manual edits.

### Order review

The settlement card now provides a pre-submit review of:

- Supplier-wise allocated quantities.
- Supplier-wise subtotals.
- Delivery location.
- Fulfilment status.
- Produce-only total.

Submission is disabled unless allocation is complete, exact, and valid.

### State and localization

- Existing account-scoped draft storage remains in use.
- Drafts now include allocation overrides while remaining compatible with older drafts that do not contain them.
- Allocation state is restored after matching results load.
- English, Hindi, and Marathi translations were added for new procurement controls and status messages.
- Loading, empty, insufficient-stock, partial, invalid-allocation, and error states remain visible.

## Exact modified files

- `package.json`
- `scripts/multi-supplier-procurement.test.mjs`
- `scripts/supplier-matching.test.mjs`
- `src/app/api/matching/find-suppliers/route.ts`
- `src/app/buyer/matching/page.tsx`
- `src/components/marketplace/matching-results.tsx`
- `src/components/marketplace/matching-search.tsx`
- `src/contexts/LanguageContext.tsx`
- `src/services/matching/matcher.ts`
- `src/services/matching/scoring.ts`
- `MULTI_01_IMPLEMENTATION_REPORT.md`

The existing modified `AGENTS.md` was not changed by this implementation.

## Backend and security validation

The existing `create_marketplace_order` RPC remains the only order creation path and was not modified.

Validated safeguards:

- Buyer authentication and verified-buyer role checks.
- Buyer profile ownership.
- Server-side product lookup.
- Row locking of product listings before stock validation.
- Server-authoritative listing price.
- Stock and MOQ validation.
- Integer quantity validation.
- Atomic inventory deduction.
- Idempotent order replay and conflicting-request rejection.
- Supplier allocation creation per farmer.
- Buyer/farmer/admin RLS visibility.
- Farmer-specific order visibility.
- Independent physical verification per order item.
- Dispatch blocking until every allocation is approved.
- Immutable route/dispatch snapshots.
- Existing blockchain outbox event generation.

No client-submitted price or client-submitted total is accepted by the order API.

## Database migration

No database migration is proposed or required for this implementation. The existing schema already supports:

- Multiple order items and multiple supplier allocations.
- Server-side pricing and stock locks.
- Supplier-specific lifecycle status.
- Independent physical verification.
- Multi-stop logistics and immutable dispatch snapshots.
- Blockchain allocation events.

## Tests and actual results

### New focused regression suite

`npm run test:multi-supplier-procurement`

Result: 21/21 passed.

Covered:

1. Single supplier complete fulfilment.
2. Multiple-farmer complete fulfilment.
3. Insufficient combined inventory.
4. MOQ constraints.
   - Includes fractional-MOQ rounding to the effective whole-unit minimum.
5. Incompatible units.
6. Commodity and variety mismatch.
7. Maximum price and distance constraints.
8. Different strategy behavior.
9. Weighted average and subtotals.
10. Manual allocation adjustment.
11. Supplier removal and recalculation.
12. Concurrent stock protection through RPC source checks.
13. Manipulated client pricing rejection.
14. Duplicate submission prevention.
15. Supplier-specific visibility.
16. Independent physical verification.
17. Multi-supplier logistics compatibility.
18. Procurement draft restoration.
19. EN/HI/MR localization.
20. Existing single-supplier workflow.

### Existing relevant suites

- `npm run test:supplier-matching`: 8/8 passed.
- `npm run test:i18n`: 4/4 passed.
- `npm run test:fix-01`: 18/18 passed.
- `npm run test:order-sql`: 7/7 passed.
- `npm run test:order-lifecycle`: 13/13 passed.
- `npm run test:physical-verification`: 6/6 passed.
- `npm run test:logistics`: 21/21 passed.

### Static validation

- `npx tsc --noEmit`: passed.
- ESLint on all modified files: passed with no warnings or errors after final cleanup.
- `npm run build`: passed; all 50 static pages generated successfully.
- `git diff --check`: passed. Git emitted only expected CRLF/LF working-copy warnings.

## Remaining limitations

- The allocation search evaluates subsets exhaustively only up to 12 candidates, but allocations within each subset are still greedy; larger candidate pools use a deterministic fallback. Neither path is a global optimization guarantee.
- Distance is Haversine straight-line distance, not road distance.
- Logistics charges are not calculated or displayed because no legitimate transport quote exists.
- Quality evidence availability is not the same as completed physical verification.
- The implementation was not browser-tested manually in this run.
- No hosted database test order was created.
- Actual road-route, dispatch, and blockchain confirmations require the normal authenticated environment and are not fabricated by this report.

## Exact manual end-to-end test instructions

Use a local development environment and a local/non-hosted test database. Do not run these steps against hosted production records.

1. Sign in as a verified buyer.
2. Open `/buyer/matching`.
3. Select a crop and unit that have live inventory.
4. Enter a quantity above the MOQ of at least one listing.
5. Select a variety if the listing has one.
6. Set a quality preference, maximum unit price, delivery location, and maximum distance.
7. Select one of the four strategies and run matching.
8. Verify the summary reflects live requested, allocated, remaining, supplier count, subtotal, weighted average, and fulfilment values.
9. Confirm that the allocation visualization uses the displayed allocated quantities.
10. Edit one allocation quantity and confirm totals and fulfilment update immediately.
11. Remove a supplier and confirm totals and remaining quantity update.
12. Add a reserve supplier and confirm MOQ and stock constraints are enforced.
13. Attempt submission with partial or invalid allocation and confirm the submit button remains disabled.
14. Complete the allocation exactly and submit.
15. Confirm the order response and open `/buyer/orders`.
16. Verify the order contains each selected listing and server-calculated subtotal.
17. Sign in as each assigned farmer and confirm only that farmer's allocation is visible.
18. Process each allocation independently through farmer confirmation.
19. As an administrator, verify each allocation independently and confirm rejection/reverification behavior if applicable.
20. Confirm dispatch remains blocked until every allocation has passed physical verification.
21. Review the generated route for multiple pickup locations and verify that the route labels straight-line fallback or road routing truthfully.
22. Confirm buyer receipt updates all supplier allocations.
23. If the local blockchain worker is enabled, verify the allocation and lifecycle events in the local outbox/chain environment.
24. Reload the page and confirm account-scoped procurement draft restoration.
25. Switch between English, Hindi, and Marathi and confirm the new procurement controls and messages are translated.

## Git diff summary

The implementation change set consisted of 10 tracked files with 727 insertions and 274 deletions, plus the new regression test and this report. At the time of this review, the implementation files are no longer shown as modified in the current working tree; only unrelated existing workspace changes and the newly added report/test remain visible. No commit was created by this implementation.
