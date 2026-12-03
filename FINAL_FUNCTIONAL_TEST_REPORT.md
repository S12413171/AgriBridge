# AgriBridge Final Role-Wise Functional Test Report

**Date:** 2026-12-02  
**Target:** `D:\AgriBridge\AgriBridge`  
**Environment:** Running Next.js app at `http://127.0.0.1:3000`; approved hosted Supabase project; YOLO service at `http://127.0.0.1:8003`.

## Verdict

**Overall: CONDITIONALLY READY for continued development; NOT READY for final role-wise sign-off.** The primary
marketplace workflow and the authenticated API paths for Farmer1, Buyer1, and
Admin passed. The retained order is delivered, stock is consistent, and the
historical route is available only through the intended roles. The owner
reports password recovery passed for Farmer2, Farmer3, and Buyer2. Remaining
blockers are authenticated browser checks, Buyer2 cross-buyer validation, and
supported-class YOLO misses. The carrot
zero-detection result is expected because carrots are not supported.

No hosted orders, business profiles, or verification points were created,
modified, or deleted, and no migrations were applied. After explicit owner
approval, the owner reports running the targeted password recovery for the
three existing Auth accounts; no account was deleted or recreated. The
previously retained order and product were reused.

## Authentication

| Feature | Role | Expected behavior | Actual behavior | Status |
|---|---|---|---|---|
| Sign in with configured demo credentials | Farmer1 | Sign-in succeeds as farmer | Supabase and app login API succeeded; returned role `farmer` | PASS |
| Sign in with configured demo credentials | Farmer2 | Sign-in succeeds as farmer | Before approved recovery: `invalid_credentials`; owner later reported all six recovery-script logins passed | PASS (owner-reported) |
| Sign in with configured demo credentials | Farmer3 | Sign-in succeeds as farmer | Before approved recovery: `invalid_credentials`; owner later reported all six recovery-script logins passed | PASS (owner-reported) |
| Sign in with configured demo credentials | Buyer1 | Sign-in succeeds as buyer | Supabase and app login API succeeded; returned role `buyer` | PASS |
| Sign in with configured demo credentials | Buyer2 | Sign-in succeeds as buyer | Before approved recovery: `invalid_credentials`; owner later reported all six recovery-script logins passed | PASS (owner-reported) |
| Sign in with configured demo credentials | Admin | Sign-in succeeds as admin | Supabase and app login API succeeded; returned role `admin` | PASS |
| Invalid credentials | Anonymous | Safe rejection and user-visible error | Browser showed “Invalid login credentials”; API returned HTTP 401 | PASS |
| Correct-role profile linkage | All six | Existing Auth users resolve to expected profiles | Prior hosted catalog checks confirmed profiles; recovery script's success selection was reported by owner; admin verification API returned six users and three farmers | PASS (prior check + owner-reported) |
| Dashboard access without a session | All roles | Protected route sends user to sign-in | Browser navigation to all three dashboard roots ended at `/login` | PASS |
| Authenticated dashboard role redirect | All roles | Correct dashboard after sign-in; wrong role denied/redirected | API role assignments and wrong-role API denials verified; authenticated dashboard redirect was not exercised in a browser | BLOCKED |
| Session persistence and logout | Buyer1 | Session survives requests/refresh and logout invalidates it | App login set a cookie; repeated `/api/orders` calls returned HTTP 200 and the same count; after sign-out, protected orders returned HTTP 401. Browser page-refresh behavior was not directly exercised. | PASS (API) |
| Registration role restriction | Public | Farmer/buyer roles may be requested; administrator role must not be user-selectable | Registration form offers Farmer/FPO and Buyer; direct `role: admin` request returned HTTP 400 before account creation | PASS |
| Successful new registration/profile creation | Public | New farmer/buyer profile is provisioned | Not submitted: doing so would create a new Auth user and could send confirmation email. Existing profile reads succeeded for working accounts. | NOT TESTED |

### Login endpoint defect corrected

The actual `POST /api/auth/login` endpoint initially returned HTTP 500 for
valid demo accounts because it called the browser Supabase client in a
server-only route. It now uses the server cookie client, returns HTTP 200 with
the verified application role and a session cookie on valid sign-in, HTTP 401
for invalid credentials, and HTTP 429 for rate limiting. Before this continuation, `farmer2@demo.com`, `farmer3@demo.com`, and
`buyer2@demo.com` returned invalid credentials. The owner subsequently
reported the targeted recovery script's all-six-login verification as
successful; this execution was not independently observed by the current
browser/API tool session.

## Role-Wise Functional Results

| Feature | Role | Expected behavior | Actual behavior | Status |
|---|---|---|---|---|
| Dashboard data and persisted statistics | Farmer | Own inventory/orders/profile/notifications load | Authenticated API returned 6 inventory items, 4 orders, profile HTTP 200, and 5 notifications | PASS (API) |
| Product editing, stock and availability | Farmer | Edits persist and ordered products retain evidence | Reused product `1fa880ee-ec34-43f8-b7e0-c2e914a22ed5`: Carrots, 18 kg, ₹42/kg, MOQ 1 kg, available, image accessible. Prior hosted workflow created/edited this listing and verified stock deduction from 20 to 18. Ordered-product deletion returned HTTP 409. | PASS (API/workflow) |
| Farmer order progression | Farmer | Assigned order visible and lifecycle advances | Prior hosted workflow persisted confirmation → processing → ready-for-pickup; current order API still returns the retained order as delivered | PASS (API/workflow) |
| Profile and farm location | Farmer | Own profile and saved location load | Profile API returned HTTP 200; prior hosted workflow confirmed verified farmer pickup coordinates. Profile editing was not submitted to avoid changing owner data. | PASS (read); edit NOT TESTED |
| Dashboard data and persisted statistics | Buyer | Own orders, marketplace listings, profile and notifications load | Authenticated API returned 4 orders, 11 inventory listings, profile HTTP 200, and 13 notifications; retained order `e6f27003-05bf-4615-818e-5577e34c901a` is delivered | PASS (API) |
| Marketplace listing and live statistics | Buyer/Public | Listings, availability and totals reflect inventory | Browser showed 11 listings, 3 suppliers, 3,287 kg. Authenticated inventory API independently returned 11 available listings, 3 farmer IDs, and 3,287 kg. | PASS |
| Search and empty state | Buyer/Public | Matching listings filter; no-match query shows recovery state | Browser search for Carrots showed two matching headings and no Tomatoes; unmatched query showed “No commodities found matching current filters” | PASS (browser) |
| Supplier matching, MOQ and stock constraints | Buyer | Matching uses actual listings and rejects invalid quantities | Prior hosted workflow found the test listing; supplier matching regression tests passed. Multi-supplier order placement and live invalid-MOQ submission were not repeated. | PASS (matching); multi-supplier live path NOT TESTED |
| Order placement, stock deduction and delivery | Buyer | Order persists, stock is deducted, delivery can be confirmed | Reused delivered order; prior hosted workflow confirmed 2 kg order, stock 20 → 18, and delivered status persisted. No duplicate order created. | PASS (prior hosted workflow) |
| Historical route and protected order data | Buyer | Own route is historical; unrelated users cannot retrieve it | Buyer and admin historical-route API returned HTTP 200, `historical: true`, original pickup/delivery stops; repeated reads left the snapshot hash unchanged. PostgreSQL simulated cross-buyer denial passed. | PASS |
| Admin dashboard data and verification registry | Admin | Platform records load from persisted data | Admin API returned 4 orders, 11 inventory listings, 6 users, 3 farmers, and 0 notifications | PASS (API) |
| Admin verification points | Admin | Existing points load and are manageable | Prior workflow found no active verification points and created none. Point-management UI and CRUD were not exercised. | NOT TESTED |
| Verification and dispatch workflow | Admin | Mandatory verification, capacity, dispatch and history enforced | Prior hosted workflow verified pre-verification dispatch and insufficient capacity were rejected with HTTP 409; API-level physical-verification simulation enabled valid dispatch and delivery. It was not a real physical inspection. | PASS (prior hosted workflow; simulated) |
| Rejection and resolution | Admin/Farmer | Rejected allocation requires resolution before re-verification | Regression coverage exists; no rejected hosted allocation was created for this pass | NOT TESTED |
| Role boundaries | Farmer/Buyer/Admin | Other roles cannot use admin or unrelated profile endpoints | Farmer and buyer requests to admin verification returned HTTP 403; cross-role profile requests returned HTTP 403; anonymous orders returned HTTP 401 | PASS (API) |
| Notifications | All roles | Each account reads only its notifications | GET returned 5 for Farmer1, 13 for Buyer1, 0 for Admin. Mark-read and notification creation were not exercised. | PASS (read); actions NOT TESTED |
| Route map rendering | Buyer/Admin | Route displays on an interactive map | Route API/snapshot passed; authenticated buyer/admin dashboard map rendering was not tested in a browser | BLOCKED |

## Integrated Workflow Evidence

The retained workflow from the previous hosted validation was reused; this
pass did not create an order:

1. Farmer listing and image upload; product edit and stock update.
2. Buyer marketplace and supplier match.
3. Order `e6f27003-05bf-4615-818e-5577e34c901a` placed for 2 kg; stock
   persisted at 18 kg.
4. Farmer confirmation, processing, and ready-for-pickup persisted.
5. Administrator performed **API-level simulated physical verification**;
   this is not evidence of a real-world inspection.
6. Mandatory verification and capacity checks blocked dispatch until valid;
   authorized dispatch persisted.
7. Buyer delivery confirmation persisted `delivered`.
8. Buyer/admin historical-route read returned the saved pickup and delivery
   stops without changing the saved snapshot.

Farmer1, Buyer1, and Admin APIs each returned the retained delivered order.
The historical evidence image remains public product-bucket content; private
consignment verification evidence was previously retrieved using an authorized
signed URL.

## Frontend and Runtime Evidence

- **Actual browser automation:** unauthenticated marketplace, login error,
  protected-route redirects, search/empty state, mobile navigation, and
  viewport behavior were exercised in the shared browser.
- At 390 px, the desktop navigation dock was visibly overflowing and hiding
  access to account/navigation controls. The dock is now hidden below 768 px;
  the mobile menu and its Login link work. At 390 px, document width matched
  the viewport; at 1280 px, desktop navigation remained visible.
- Marketplace inventory images loaded without failed image requests; the
  retained Carrots image returned HTTP 200 and was visually confirmed as
  carrots.
- No unexpected browser console errors or HTTP 500 responses remained in the
  final marketplace run. The HTTP 400 emitted by the intentionally invalid
  sign-in was expected; navigation-aborted inventory requests were caused by
  the test moving away before loading completed.
- Authenticated dashboards, profile-edit forms, order maps, and responsive
  authenticated layouts were not represented as browser-passed because a
  valid account session was not entered into the shared browser.

### YOLO quality assessment

The quality service returned healthy with `model_loaded: true` and model
version `vegqual-yolo11n-best`. The model supports potato, bitter gourd,
brinjal, capsicum, onion, pointed gourd, and tomato. Carrot is unsupported, so
zero detections on the retained carrot product image are expected and do not
by themselves indicate a defect. The model was not retrained or replaced.

## Corrections Implemented

1. [src/app/api/auth/login/route.ts](./src/app/api/auth/login/route.ts): use
   the server Supabase client in the route; map invalid credentials to 401 and
   rate limits to 429 rather than returning 500.
2. [src/components/shared/animated-top-dock/styles.css](./src/components/shared/animated-top-dock/styles.css):
   hide the desktop dock below the medium breakpoint so the mobile menu and
   account controls remain reachable.
3. Added [scripts/auth-login.test.mjs](./scripts/auth-login.test.mjs) and the
   `test:auth-login` package script for valid sign-in, invalid credentials,
   rate limiting, and missing-credential handling.

No migration or database changes were made.

## Validation Results

| Check | Result |
|---|---|
| `npm run test:auth-login` | 4 passed |
| `npm run test:farmer-workflow` | 8 passed |
| `npm run test:marketplace` | 10 passed |
| `npm run test:supplier-matching` | 6 passed |
| `npm run test:order-lifecycle` | 13 passed |
| `npm run test:logistics` | 13 passed |
| Focused regression total | 54 passed, 0 failed |
| `npx tsc --noEmit` | PASS |
| ESLint on changed route/test files | PASS |
| Production build | Not rerun in this pass; prior core validation build remains successful |
| Targeted recovery Node script syntax | PASS (`node --check`) |
| Secure PowerShell wrapper syntax | PASS (PowerShell parser) |
| Hosted password recovery execution | Owner-reported PASS for the three approved accounts and all six login verifications; script output was not captured in this tool session |

## Changed Files

- [package.json](./package.json)
- [src/app/api/auth/login/route.ts](./src/app/api/auth/login/route.ts)
- [src/components/shared/animated-top-dock/styles.css](./src/components/shared/animated-top-dock/styles.css)
- [scripts/auth-login.test.mjs](./scripts/auth-login.test.mjs)
- [scripts/recover-demo-auth-passwords.mjs](./scripts/recover-demo-auth-passwords.mjs)
- [scripts/run-targeted-demo-auth-recovery.ps1](./scripts/run-targeted-demo-auth-recovery.ps1)
- [FINAL_FUNCTIONAL_TEST_REPORT.md](./FINAL_FUNCTIONAL_TEST_REPORT.md)

## Remaining Blockers and Follow-Up

- **Demo credentials:** the owner reports that password-only recovery for
  `farmer2@demo.com`, `farmer3@demo.com`, and `buyer2@demo.com` and all six
  individual login checks passed. The tool session did not independently
  observe the script output. Do not run the all-account seeder.
- **Authenticated browser completeness:** role APIs and prior hosted workflows
  passed, but browser login, dashboard refresh, authenticated maps, and
  responsive role dashboards remain unverified in a browser.
- **YOLO:** evaluate representative human-labelled held-out images before
  relying on quality predictions; the current model remains unchanged.
- **Production limitation:** product images remain in the public bucket.
  Historical images cannot be claimed private; this remains documented.
- **Not repeated live:** profile edits, new registration/profile creation,
  live multi-supplier order placement, admin buyer-management actions,
  verification-point CRUD, rejection-resolution, and notification mutations.
  These were not performed to avoid introducing test users or modifying
  existing records.

### Role-wise readiness

- **Farmer:** **CONDITIONALLY READY** — Farmer1 workflows and API data pass;
  the owner reports Farmer2/3 recovery succeeded; supported potato/brinjal
  samples produced zero detections, and authenticated UI rendering remains
  unverified.
- **Buyer:** **CONDITIONALLY READY** — Buyer1 marketplace, orders, stock,
  delivery, and route-history APIs pass; Buyer2 recovery is owner-reported,
  but its cross-buyer denial and map UI remain unverified.
- **Administrator:** **READY at API/workflow level** — Admin authentication,
  registry data, verification simulation, dispatch enforcement, and route
  history pass. Authenticated dashboard rendering and verification-point
  management UI remain unverified.
- **Overall:** **CONDITIONALLY READY** — core marketplace workflows are
  operational for the working demo accounts; independently verify the
  owner-reported recovery and complete authenticated browser checks before
  claiming all six accounts and role UIs are fully validated.

## Targeted Follow-Up (2026-12-02)

This continuation did not repeat the prior 54 passing Node tests or database
audit. Direct, service-token-authenticated requests to the local quality service used
category-named images already in `public/images`; no new files or hosted
records were created.

| Input image | Expected category | Actual HTTP/result | Assessment |
|---|---|---|---|
| `potatoes.jpg` | Potato (supported) | HTTP 200; zero detections; freshness `null`; zero fresh/defective counts; no grade field; zero-detection warning present | Miss on this sample; no grade fabricated |
| `brinjal.jpg` | Brinjal (supported) | HTTP 200; zero detections; freshness `null`; zero fresh/defective counts; no grade field; zero-detection warning present | Miss on this sample; no grade fabricated |
| `onions.jpg` | Onion (supported) | HTTP 200; 8 Onion detections: 4 fresh, 4 defective; reported visible freshness 50% | Inference returned predictions; not a quality-accuracy metric |
| `tomatoes.jpg` | Tomato (supported) | HTTP 200; 4 detections: 3 Capsicum/fresh and 1 Onion/defective; no Tomato detections. The input image was visually confirmed as tomatoes. | Confirmed sample misclassification; do not rely on this output as a tomato grade |
| `carrots.jpg` | Carrot (unsupported) | HTTP 200; zero detections; freshness `null`; no grade field; zero-detection warning present | Expected unsupported-class handling |

The class endpoint returned all 14 configured fresh/defective classes covering
exactly the seven supported vegetables. For zero detections, the API reports
`visible_freshness_percentage: null`, zero counts, and a warning rather than a
percentage or grade. The frontend source renders the missing percentage as a
dash and an empty-detection message; authenticated browser rendering of this
state was not exercised. These catalog images are not a held-out,
human-labelled evaluation set. No accuracy or detection metrics are claimed.
The tomato misclassification and potato/brinjal misses are limitations to
resolve with a representative labelled evaluation before relying on model
predictions.

### Demo account recovery — approved and owner-reported complete

The targeted, non-destructive recovery procedure is:

1. In Supabase Dashboard > Authentication > Users, locate **only**
   `farmer2@demo.com`,
   `farmer3@demo.com`, and `buyer2@demo.com`, one at a time.
2. Verify each existing Auth user and corresponding `public.users` profile.
   Record the existing Auth/profile ID and role before any reset. Do not delete
   or recreate accounts.
3. Use the targeted recovery script below to update only the password on each
   existing Auth user. Do not change email, confirmation status,
   `user_metadata`, `app_metadata`, role, or profile fields. Do not run
   `seed-demo-auth.mjs` or any general seeder. Enter the new password only in
   the hidden local prompt, never in chat or a report.
4. The owner reports the script verified the same Auth/profile IDs and roles
   and tested each account separately. Role-correct landing pages are still
   part of the uncompleted browser checks below.

**Approval and result:** the owner approved recovery for exactly these three
accounts and subsequently reported that the targeted script completed all six
login checks successfully. The recovery script output was not captured by
this tool session; the current local `DEMO_TEST_PASSWORD` was 11 characters,
so the script used its hidden prompt for a new password.

The owner-run command, from the project root in an interactive PowerShell
terminal, was:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\run-targeted-demo-auth-recovery.ps1
```

The command requests the explicit three-account confirmation, securely
prompts for the new password, preflights the approved hosted project and all six existing
Auth/profile links, updates only the three named existing Auth user passwords,
verifies IDs/roles/metadata remain unchanged, and individually checks all six
logins (using the existing local password for the other three). It never
prints the passwords and does not invoke the general seed script.
An earlier invocation without the new secure-password input exited during
local configuration validation before any hosted Admin API call; it made no
changes.

### Authenticated browser and cross-buyer checks — blocked on account sessions

Browser automation is available and the local app is responding. The owner
indicated that the Farmer dashboard was visible, but the page available to the
test tool still displayed `/login`; directly navigating to
`/farmer/dashboard` redirected to `/login`. That navigation had no console
errors or failed network requests. The authenticated session was therefore
not available to the test page and dashboard rendering is not claimed.
Passwords will not be requested in chat or copied into browser-tool arguments.
The owner can sign into `http://127.0.0.1:3000` directly in the exact shared
browser page for Farmer1, Buyer1, Admin, and Buyer2, leaving each session open
for the checks below:

- Confirm the correct role dashboard renders; visit the role's navigation
  links, dashboard cards, profile, and existing order details. Refresh the
  page and confirm the session and data persist.
- For Buyer1 and Admin, open the retained order
  `e6f27003-05bf-4615-818e-5577e34c901a`; verify its saved route map/stops
  render. For Farmer1, inspect the existing incoming-order/product pages.
- Inspect visible form validation without submitting writes; do not change
  profiles, products, order status, verification, or dispatch records.
- Inspect browser console and network failures, then use the UI logout and
  confirm the protected dashboard returns to sign-in.
- With a Buyer2 session, issue authenticated
  `GET /api/ai/route-optimization?order_id=e6f27003-05bf-4615-818e-5577e34c901a`;
  it must not return Buyer1's route snapshot (expected inaccessible/not-found
  response). Recheck the same route as Buyer1 and Admin for authorized access.

No authenticated browser result or live Buyer2 cross-buyer result is claimed
until these steps are executed.

### Updated readiness

- **Farmer:** **CONDITIONALLY READY** — Farmer1 workflows and API data pass;
  Farmer2/3 recovery is owner-reported as successful; sample potato/brinjal
  misses need a representative model evaluation.
- **Buyer:** **CONDITIONALLY READY** — Buyer1 marketplace, orders, stock,
  delivery, and route-history APIs pass; Buyer2 recovery is owner-reported,
  but live cross-buyer validation and map UI remain unverified.
- **Administrator:** **READY at API/workflow level** — existing admin API
  workflow passed; authenticated browser dashboard/map rendering remains
  unverified.
- **Overall:** **CONDITIONALLY READY for continued development; NOT READY for
  final role-wise functional sign-off** pending independently observed
  authenticated browser checks and Buyer2 cross-buyer verification. The
  supported-class model errors are an operational limitation; carrot's
  zero-detection result is expected because carrots are unsupported.

## Continuation: Navigation, Route History, and Admin Operations

This continuation implemented the requested core navigation/logistics updates
and did not repeat the prior hosted database audit or alter hosted records.

| Area | Expected behavior | Actual behavior | Status |
|---|---|---|---|
| Public landing page | Explain the real marketplace flow and link to working entry points without fabricated demo/system-health claims | Public page rendered in the browser at desktop and 390px mobile widths. The obsolete “800kg Tomato Order Flow” footer link and static “All Systems Operational” / offline-fallback claims were removed. Body scroll width was 384px and matched its client width at the mobile viewport. | PASS (browser) |
| Protected admin order detail | Anonymous visitor is denied and sent to sign-in with the requested path retained | Direct browser navigation to `/admin/orders/<id>` redirected to `/login?next=...`. Authenticated admin order-detail rendering remains unverified because no admin session was available in the shared browser. | PASS (anonymous guard); authenticated view BLOCKED |
| Admin order access | Admin can inspect allocations and persisted status history without being sent to a buyer-only route | Added an admin-scoped order detail page, switched dashboard order links to it, and added summary attention actions for pending farmer verification, pending orders, ready-for-inspection/dispatch planning, and in-transit orders. The page consumes existing authenticated APIs and does not mutate order data. | Implemented; live admin session BLOCKED |
| Historical route resilience | Failure loading route history must not discard an otherwise loaded order | Buyer order details now keep the successfully loaded order and show the existing “estimate unavailable” state when the separate saved-route request fails. Admin details use the same read-only historical-route loader. | PASS (regression tests) |
| Historical route snapshot | Display only the immutable saved route; never silently recalculate a past dispatch | Shared loader accepts only responses marked `historical: true`; missing, failed, or non-historical responses are shown as unavailable. The admin detail view states that no route is recalculated. | PASS (regression tests); no new hosted snapshot read in this continuation |
| Location-picker interactions | Changing location through map clicks or marker drag clears stale address suggestions | Removed effect-driven state updates; map interactions now clear the suggestion at the action source. | PASS (TypeScript/ESLint/build) |
| Browser console/network | No unexpected browser errors or failed application requests | No console errors were captured during the public landing-page reload. A development-server full reload was logged; one navigation request was aborted during that reload (`ERR_ABORTED`). No authenticated API/network behavior was tested in this browser pass. | PASS for public page; authenticated flows BLOCKED |

### Continuation validation

| Check | Result |
|---|---|
| `npm run test:auth-login` | 7 passed, 0 failed (includes the four existing login tests and three role-path tests) |
| `npm run test:logistics` | 16 passed, 0 failed (includes 13 existing logistics tests and three saved-route regression tests) |
| `npx tsc --noEmit` | PASS |
| ESLint on all changed application/auth/logistics UI files | PASS |
| `npm run build` | PASS; production build completed and included `/admin/orders/[id]` |
| Browser | Public landing page rendered; mobile horizontal overflow check passed; unauthenticated admin detail redirected to login |

The earlier focused total of 54 tests is retained as previously reported and
is not re-added to these reruns. This continuation reran targeted suites only.

### Files changed in the continuation

- [package.json](./package.json)
- [src/app/admin/dashboard/page.tsx](./src/app/admin/dashboard/page.tsx)
- [src/app/admin/orders/[id]/page.tsx](./src/app/admin/orders/[id]/page.tsx)
- [src/app/buyer/orders/[id]/page.tsx](./src/app/buyer/orders/[id]/page.tsx)
- [src/components/logistics/location-picker.tsx](./src/components/logistics/location-picker.tsx)
- [src/components/shared/footer.tsx](./src/components/shared/footer.tsx)
- [src/contexts/LanguageContext.tsx](./src/contexts/LanguageContext.tsx)
- [src/lib/logistics/historical-route.ts](./src/lib/logistics/historical-route.ts)
- [scripts/historical-route.test.mjs](./scripts/historical-route.test.mjs)
- [FINAL_FUNCTIONAL_TEST_REPORT.md](./FINAL_FUNCTIONAL_TEST_REPORT.md)

No migration was changed or applied. No password was reset and no hosted
business record was created, modified, or deleted.

### Remaining readiness gaps

- **Authenticated browser testing remains BLOCKED**: Farmer1, Buyer1, Admin,
  and Buyer2 dashboard rendering, forms, maps, refresh/logout, and Buyer2
  cross-buyer denial have not been independently exercised in the browser.
- **Farmer profile edits, buyer delivery-location edits, registration writes,
  verification-point CRUD, rejection-resolution, notification mutations, and
  new order placement** remain untested in this continuation; no records were
  changed to force these scenarios.
- **YOLO model quality remains a limitation**: previous sample observations
  include supported-class misses/misclassification. No representative
  held-out labelled evaluation or quality metric was produced.
- **Storage remains public for product images**; no privacy claim is made for
  historical product images. Consignment evidence uses the existing protected
  evidence flow.
- **RAG + Gemini integration has not started.**

**Updated overall verdict: CONDITIONALLY READY for continued development; not
fully signed off for authenticated role-wise browser functionality.**

## Latest UI/UX Continuation

This continuation completed the targeted public-navigation, verification-map,
dashboard, route-map, and saved-route improvements. It did not repeat the prior
hosted database audit, authenticated account recovery, or the previously
reported 54-test run.

| Feature | Role | Expected behavior | Actual behavior | Status |
|---|---|---|---|---|
| Public landing and marketplace summary | Public | Show truthful marketplace entry points, supply-chain flow, and current listing information | Production browser showed the illustrative supply-chain network with its disclaimer, all workflow sections, and live inventory summary: 11 available listings from 3 suppliers. No sample order volumes, savings, or predictions were presented as live data. | PASS (browser) |
| Public navigation anchors | Public | Farmer, workflow, market-insights, and about links resolve to existing sections | Desktop/mobile navigation and footer destinations point to `for-farmers`, `how-it-works`, `market-insights`, and `about-us`; all four section IDs exist. | PASS (browser inspection) |
| Mobile and desktop layout | Public | Navigation remains usable without horizontal page overflow | At 390px mobile viewport, document client/scroll widths were both 384px; mobile menu showed the public section links. At 1440px, client/scroll widths were both 1434px and the desktop dock was visible. | PASS (browser) |
| Redundant farmer CTA | Public | Retain marketplace and farmer navigation while removing only the redundant “Sell Your Produce” CTA | Footer “Sell Your Produce” button is absent; the For Farmers section, Producer Portal, and registration entry points remain available. | PASS (browser) |
| Public browser errors | Public | No unexpected console errors or failed requests on the tested page | Production-page reload captured 0 console errors and 0 failed requests. | PASS (browser) |
| Verification-point location input | Administrator | Address search must not submit the enclosing registration form; selecting a location must discard stale search results | LocationPicker no longer renders a nested form; search Enter is handled, all picker buttons are explicitly non-submit, and map/device selection clears stale suggestions. Regression test parses the TSX structure. The authenticated verification-point screen was not exercised. | PASS (targeted regression); authenticated UI BLOCKED |
| Farmer action summary | Farmer | Show live pending, preparing, and ready-for-pickup allocations | Dashboard counts are computed from the authenticated `/api/orders` response and link to order management. No authenticated dashboard rendering was available. | Implemented; browser BLOCKED |
| Buyer order progress | Buyer | Show live saved order counts and clearly gate delivery confirmation | Dashboard status counts derive from returned buyer orders; in-transit details link to the order page and explicitly advise confirmation only after physical arrival. No authenticated dashboard rendering was available. | Implemented; browser BLOCKED |
| Route map stop presentation | Buyer/Admin | Distinguish pickups, deliveries, and verification stops; expose route order and location details | Map markers use distinct colors; exact shared coordinates are grouped without shifting locations; popups show grouped stop details; keyboard-accessible marker titles and an interactive ordered list focus stops; invalid coordinates show an actionable error. No authenticated route map was opened. | PASS (targeted regression/build); runtime map BLOCKED |
| Historical delivery details | Buyer | Show saved dispatch time, route-based ETA/remaining estimate and verification snapshot without recalculating | Buyer details validate route shape/coordinates and accept only `historical: true`; display saved ETA and remaining time, report unavailable snapshots without reconstruction, and label verification as an application record rather than proof of a real-world inspection. Route-fetch errors remain separate from the order request. | PASS (regression/type/build); authenticated page BLOCKED |

### Latest validation

| Check | Result |
|---|---|
| `npm run test:logistics` | 18 passed, 0 failed (includes historical-route, nested-form, and route-map regressions) |
| `npm run test:auth-login` | 7 passed, 0 failed |
| `npx tsc --noEmit` | PASS |
| ESLint on all directly changed application, dashboard, logistics, footer, language, and test files | PASS |
| `npm run build` | PASS; production build completed |
| Production browser at 390px and 1440px | PASS for tested public page and navigation |

The earlier 54-test result remains a prior result and is not added to these
targeted reruns. The current reruns overlap existing auth/logistics tests and
are reported separately.

### Latest changes and safety boundaries

Changed in this continuation: `src/app/page.tsx`,
`src/app/buyer/dashboard/page.tsx`, `src/app/farmer/dashboard/page.tsx`,
`src/app/buyer/orders/[id]/page.tsx`,
`src/components/logistics/location-picker.tsx`,
`src/components/logistics/route-map.tsx`, `src/components/shared/footer.tsx`,
`src/app/globals.css`, `src/contexts/LanguageContext.tsx`,
`src/lib/logistics/historical-route.ts`, `scripts/logistics.test.mjs`, and
`scripts/historical-route.test.mjs`. The complete working-tree file list is in
`MASTER_CORE_COMPLETION_REPORT.md`.

No migrations were changed/applied, no hosted records or passwords were
changed, no new orders were created, and RAG + Gemini work has not started.
Historical product images remain in the public bucket; this continuation does
not claim they are private. The prior YOLO sample limitations remain; no new
model evaluation or metric is claimed.

### Final readiness after this continuation

**CONDITIONALLY READY to continue core development; authenticated role-wise
functional sign-off remains BLOCKED.** The public page and tested navigation
passed in a production browser, and targeted source tests, typecheck, lint,
and production build passed. Farmer/Buyer/Admin authenticated screens,
interactive route-map rendering, Buyer2 cross-buyer denial, and the remaining
write workflows still require real authorized browser sessions and safe test
data before they can be marked passed.
