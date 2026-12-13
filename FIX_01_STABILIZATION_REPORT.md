# FIX-01 Stabilization Report

## 1. Confirmed root cause

The tab switch itself did not call `router.refresh()`, `router.replace()`, or `window.location.reload()`. The observed state loss was caused by application lifecycle work:

- `useAuth()` refetched the profile for every `TOKEN_REFRESHED` event and replaced the `user` object even when the identity and authorization values were unchanged.
- In the farmer layout, `useFarmerProfile()` depended on that object and entered `profileLoading` on every replacement. The layout then rendered its loading screen, unmounted the active page, and discarded component state.
- The buyer dashboard also re-fetched orders on `window.focus` and `visibilitychange`, which was unnecessary for ordinary tab switching.
- The buyer matching page initialized its criteria before account-scoped draft restoration completed, allowing default data to race with restored procurement state.

The application did not need a full browser reload to lose state; the authentication/profile remount and focus revalidation were sufficient.

## 2. Exact files and functions modified

- `src/lib/quality/identity.ts`
  - `canonicalSupportedVegetableKey`
  - `matchesExpectedCommodity`
  - `getDetectedCropForConfirmation`
- `src/types/quality.ts`
  - Added `models_agree_different_crop` and `models_disagree` identity outcomes.
- `src/lib/quality/hybrid-assessment.ts`
  - `combineQualityAssessment`
  - `classifyProductIdentity`
  - `isFarmerListingAssessmentEligible`
- `src/components/quality/quality-assessment.tsx`
  - `QualityAssessment`
  - `ResultSummary`
  - `QualityAssessmentStatus`
- `src/app/farmer/products/page.tsx`
  - Farmer listing draft restoration/save/clear behavior
  - Detected-crop confirmation callback
- `src/app/buyer/matching/page.tsx`
  - Account-scoped procurement draft restoration/save/clear behavior
  - Draft-first matching initialization
- `src/app/buyer/dashboard/page.tsx`
  - Removed focus/visibility-triggered order revalidation.
- `src/hooks/useAuth.ts`
  - `fetchUserRole`
  - Supabase `onAuthStateChange` handling
  - `signOut`
- `src/lib/auth/session-events.ts`
  - `shouldRefreshAuthProfile`
- `src/lib/storage/user-drafts.ts`
  - `loadUserDraft`
  - `saveUserDraft`
  - `clearUserDraft`
  - `clearUserDrafts`
- `scripts/quality-assessment.test.mjs`
- `scripts/fix-01-stabilization.test.mjs`
- `package.json`
- `FIX_01_STABILIZATION_REPORT.md`

## 3. Vegetable assessment corrections

- Added distinct outcomes for:
  - Both models agree with the declared crop.
  - Both models agree with each other and differ from the declared crop.
  - YOLO and Gemini disagree.
  - Missing or unavailable identity evidence.
- Added context-specific headings and explanations.
- Reused canonical supported-crop aliases for singular/plural and alias normalization.
- Added an explicit **Use detected crop** action only when both models agree on one supported crop that differs from the selection.
- Confirmation updates the farmer selection and immediately reassesses the existing photograph with the confirmed crop.
- Crop and photograph changes invalidate prior results and ignore late responses from stale assessment requests.
- Raw YOLO detections, bounding boxes, confidence values, warnings, and advisory disclaimers remain unchanged.
- Automated listing eligibility remains restricted to `consistent_assessment`.
- Existing server-side physical verification and order allocation safeguards remain unchanged.

## 4. Authentication and component lifecycle corrections

- `TOKEN_REFRESHED` no longer refetches the profile or changes the authenticated user object.
- `SIGNED_IN`, `INITIAL_SESSION`, and `USER_UPDATED` retain legitimate profile/authorization checks.
- `SIGNED_OUT` and authorization failures continue to clear authentication state and redirect through the existing protected layouts.
- Auth user state is only replaced when identity, email, role, or verification state actually changes.
- The farmer profile hook no longer receives a synthetic user-object change on normal token refresh.
- Focus and visibility listeners were removed from the buyer dashboard.
- No global data revalidation or Supabase token refresh was disabled.

## 5. Draft persistence and security safeguards

- Added versioned, user- and role-scoped local-storage drafts.
- Farmer drafts preserve crop, custom crop, variety, category, quantity, unit, price, dates, grade, and modal state.
- Buyer drafts preserve procurement criteria, edited parameters, location, address, coordinates, and parameter-editor state.
- Drafts are capped at 64 KiB and validated before restoration.
- Draft storage does not contain authentication tokens, credentials, biometrics, verification evidence, photographs, or assessment proofs.
- Photographs and assessments remain in component memory during ordinary tab switching. After a real browser reload, the UI restores safe text values and asks the farmer to re-upload and reassess.
- Drafts are cleared after successful listing/order submission, explicit farmer cancellation/reset, logout, and account switching.
- Account and role keys prevent cross-account and cross-role restoration.
- The draft format includes a version and account identity; invalid or mismatched records are ignored.

## 6. Tests executed and actual results

All commands were executed from `D:\AgriBridge\AgriBridge`.

- `npm run test:fix-01`
  - Passed: 18/18.
  - Covers identity cases, alias normalization, explicit confirmation, token refresh, draft restore/isolation, and logout cleanup.
- `npm run test:physical-verification`
  - Passed: 6/6.
  - Confirms physical verification, exact-image proof, authorization, identity gates, and order allocation safeguards.
- `npx tsc --noEmit`
  - Passed.
- ESLint on all modified TypeScript/JavaScript files
  - Passed.
- `npm run build`
  - Passed. Next.js compiled, type-checked, generated all 50 static pages, and completed production optimization.
- `git diff --check`
  - Passed after removing trailing blank-line whitespace.

## 7. Remaining limitations and unverified behavior

- Browser interaction validation was not performed because no browser page was shared with this session. The implementation was validated by automated tests, type checking, lint, and a production build.
- A true browser reload or Chrome tab discard cannot preserve an in-memory `File` object or assessment. The application deliberately requests re-upload/reassessment after such a reload.
- Browser-controlled tab discard or memory eviction can still discard React state; no application code can guarantee preservation in that scenario.
- The existing quality handoff remains a session-scoped IndexedDB mechanism for the quality-to-listing flow; it does not become a custom authentication or verification evidence store.

## 8. Manual browser testing instructions

1. Start the application with `npm run dev`.
2. Sign in as a farmer and open **My Products**.
3. Start a listing, enter crop, variety, quantity, price, dates, and grade, then switch to another browser tab and return.
4. Confirm the modal and all entered values remain intact.
5. Upload a potato photograph while **Tomatoes** is selected. Confirm that the result says both models agree on a different crop and offers **Use detected crop: Potatoes**.
6. Confirm the action updates the crop to **Potatoes** and reassesses the existing photograph.
7. Change the crop or replace the photograph during analysis and confirm that an older response does not reappear.
8. Reload the page during an unfinished listing, then confirm text values restore and the photograph/assessment require re-upload/reassessment.
9. Submit or cancel the listing and confirm the draft does not reappear.
10. Sign out, sign in with another account, and confirm no prior account's draft appears.
11. Sign in as a buyer, edit procurement criteria and location, switch tabs, and confirm the values and active parameter editor remain.
12. Reload the buyer matching page and confirm safe criteria/location values restore; rerun the match if needed.
13. Confirm normal token refresh does not show a loading/remount screen or clear an active form.
14. Sign out or let authorization expire and confirm the existing login/authorization redirect still occurs.
15. Confirm admin physical verification and order-time safeguards still require the existing proof and authorization.

## 9. Git diff summary

The tracked implementation diff at the time of validation contained:

- 11 tracked files changed.
- 364 insertions and 72 deletions.
- New files added for the stabilization tests, auth event policy, and user draft storage.
- `FIX_01_STABILIZATION_REPORT.md` was added as the requested report.

The working tree also contained unrelated pre-existing changes in `AGENTS.md`, `APP_01_FINAL_APPLICATION_READINESS_REPORT.md`, and `blockchain/proposed-migration-020.sql`; these were not modified for FIX-01.
