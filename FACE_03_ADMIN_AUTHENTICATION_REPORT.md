# FACE-03 Admin Authentication Report

## Status

Implemented and locally validated:

- Mandatory facial enrollment and verification for administrators.
- Owner-issued, expiring, single-use, email-bound registration invitations.
- Owner-issued initial enrollment and template-replacement authorization.
- Session-bound facial authentication grants.
- Server-side and database enforcement for privileged admin operations.
- Removal of the optional facial settings experience for farmers, buyers, and admins.
- English, Hindi, and Marathi UI strings for the mandatory workflow.

Not validated here:

- Real webcam capture, camera permission behavior on a physical device, and recognition accuracy.
- Validated liveness or presentation-attack detection. Buffalo-L is used only for face recognition and challenge movement checks.
- Hosted Supabase migration application or production deployment.

No hosted migration was applied, no deployment occurred, and no biometric enrollment was created.

## Root Cause

FACE-01 and FACE-02 modeled facial verification as an optional account-security feature. The original login endpoint returned a normal Supabase session after password authentication, and the face endpoints allowed an authenticated user to enroll or replace a template without an owner-issued authorization. The UI also exposed optional face controls in farmer, buyer, and admin account settings.

The corrected model makes facial authentication an administrator access prerequisite:

1. Password credentials establish only a restricted authentication-pending session.
2. The server resolves the authoritative role from `public.users`.
3. An admin must complete a fresh challenge for every new login.
4. A successful match creates a short-lived grant bound to the Supabase JWT `session_id`.
5. Privileged APIs and database RPCs require both the admin role and a valid current grant.

## Corrected Registration Workflow

Farmer and buyer registration remain on the existing Supabase sign-up flow.

For an admin:

1. The owner issues a one-time registration authorization for the exact email address.
2. The registration API validates and reserves the authorization with a row lock.
3. The server creates the Supabase auth identity and a pending admin profile.
4. The pending profile is not operational because `is_verified` remains false.
5. The UI displays the camera only after credentials are accepted and the server issues a challenge.
6. Three frames are processed by the existing Buffalo-L service.
7. The encrypted template is stored server-side.
8. The authorization is consumed atomically and the admin becomes operational.

If account creation or enrollment fails, the account remains pending and cannot access admin resources. The owner can issue a new authorization or reuse the still-valid reservation to retry.

## Corrected Login Workflow

Farmer and buyer login behavior remains unchanged.

For an admin:

1. The server validates Supabase credentials.
2. The authoritative role is read from `public.users`.
3. A restricted Supabase session is established but no admin access is granted.
4. If the account has no template, the UI requires owner-issued initial enrollment.
5. Otherwise, the server verifies the face service and issues a fresh account-bound and session-bound challenge.
6. The UI displays the camera inside the login experience.
7. A successful match creates a 30-minute grant bound to the current JWT `session_id`.
8. The browser reloads into the admin workspace only after the grant is present.

Incorrect faces, expired/replayed challenges, unavailable services, missing templates, invalid sessions, and disabled facial configuration deny admin access. Normal token refresh keeps the same `session_id`, so it does not restart facial verification.

## Admin Registration Authorization

Migration 028 adds `public.admin_authorizations`, which stores:

- A SHA-256 hash of the one-time token.
- Registration email binding or existing-admin account binding.
- Kind: registration, initial enrollment, or template replacement.
- Expiry, claim, consumption, and revocation timestamps.

The table and its functions are inaccessible to `anon` and `authenticated`. Only `service_role` can reserve, validate, consume, or release authorizations.

The auth-user trigger permits an admin auth identity only when a trusted seed marker is present or when a registration authorization has been reserved for the exact auth user and email.

## Existing Admin Initial Enrollment

The existing admin account is not recreated. The owner issues `initial_enrollment` authorization for that exact account:

```powershell
npm run admin:authorize -- --kind initial_enrollment --email admin@example.com --ttl-minutes 60
```

The admin signs in with the existing password, enters the owner-issued token, and completes facial enrollment. The authorization is consumed only after a valid template is stored.

Template replacement uses the same flow with `template_replacement`. The previous template is replaced only after owner authorization and successful enrollment; existing grants are revoked.

Ordinary account settings cannot remove or disable the mandatory credential.

## Session-Bound Facial Authentication

Migration 028 adds `public.admin_face_authentication_grants`:

- `user_id`
- Supabase JWT `session_id`
- Issued and expiry timestamps
- Revocation timestamp and reason

The server obtains `session_id` from the authenticated access-token payload. The database helper compares it with `auth.jwt()->>'session_id'`. A grant is valid only when:

- The user is an active admin.
- The template exists.
- The session ID matches.
- The grant is unrevoked and unexpired.

Logout revokes the current session grant. Template replacement revokes existing grants. Account deactivation (`is_verified = false`) fails the grant check.

## Server-Side and Database Authorization Coverage

The following privileged API paths now require a valid facial grant:

- Admin verification and authorized-verifier APIs.
- Verification-point administration.
- Consignment assessment, verification, evidence, and resolution.
- Dispatch authorization.
- Admin order-status changes.
- Admin route optimization and assistant operations.
- Admin notification and demo operations.

Database enforcement includes:

- `is_admin()` now means an active admin with a valid face grant.
- Admin RLS policies for verification points, consignment records, evidence snapshots, orders, route stops, and related tables use the grant-aware helper.
- Sensitive RPCs are renamed to `_legacy` and no longer executable by `authenticated`; wrappers require the grant.
- Wrapped RPCs include admin verification, order status, dispatch, physical verification, resolution, assistant overview, verification context, route context, dispatch snapshot, and traceability event reads.
- The physical-verification RPC additionally rejects actor IDs that do not match `auth.uid()`.

## Removed Optional Face UI

Removed:

- `src/app/settings/security/page.tsx`
- `src/app/settings/layout.tsx`
- `src/components/face-auth/face-verification-settings.tsx`

Removed navigation entries from:

- [src/app/farmer/layout.tsx](src/app/farmer/layout.tsx)
- [src/app/buyer/layout.tsx](src/app/buyer/layout.tsx)
- [src/app/admin/layout.tsx](src/app/admin/layout.tsx)

The optional enrollment, verification, removal, password reauthentication, and fallback UI is no longer present.

## Migration 028

Added [supabase/migrations/028_mandatory_admin_face_authorization.sql](supabase/migrations/028_mandatory_admin_face_authorization.sql).

It adds:

- Owner authorization and session grant tables.
- Row-level-security deny policies.
- Service-role-only authorization/grant functions.
- A grant-aware admin helper.
- A guarded admin auth-user trigger.
- Privileged RPC wrappers.
- Grant-aware RLS helper updates.

Migration 027 was not edited or reapplied.

### Template-existence gap in applied migration 028

The requested template-existence checks were **not included** before migration 028 was applied:

- `public.is_admin_face_authorized()` checks role, verification, session, grant expiry, and revocation, but does not require a row in `public.face_verification_templates`.
- `public.require_admin_face_grant()` checks the same conditions but also does not require a template.

The separate `public.grant_admin_face_authentication()` function does require a template before issuing a grant. This gap should be addressed by a new corrective migration; migration 028 was not modified.

Native PostgreSQL 17.12 validation was performed against an isolated local database. Migration 028 applied successfully. The database tests verified:

- No grant: privileged RPC denied.
- Valid current session grant: privileged RPC and RLS access succeed.
- Cross-session grant reuse: denied.
- Cross-account grant reuse: denied.
- Logout revocation: denied.
- Legacy privileged RPC execute privilege: revoked.
- Invitation expiry and exact email binding: enforced.
- Invitation single-use consumption: enforced.
- Two concurrent consumers: exactly one succeeded.

The full repository migration sequence could not be run because the portable server lacks the unrelated `pgvector` extension required by migration 018. Migrations 001–017 and 019–028 were applied successfully in the isolated database; migration 020's `extensions` schema was bootstrapped locally for test purposes.

## Exact FACE-03 Files Changed

- [.env.example](.env.example)
- [package.json](package.json)
- [scripts/auth-login.test.mjs](scripts/auth-login.test.mjs)
- [scripts/face-auth.test.mjs](scripts/face-auth.test.mjs)
- [scripts/provision-admin-authorization.ts](scripts/provision-admin-authorization.ts)
- [scripts/run-sql-test.mjs](scripts/run-sql-test.mjs)
- [scripts/test-face-admin-concurrency.mjs](scripts/test-face-admin-concurrency.mjs)
- [src/app/admin/layout.tsx](src/app/admin/layout.tsx)
- [src/app/buyer/layout.tsx](src/app/buyer/layout.tsx)
- [src/app/farmer/layout.tsx](src/app/farmer/layout.tsx)
- [src/app/login/page.tsx](src/app/login/page.tsx)
- [src/app/register/page.tsx](src/app/register/page.tsx)
- [src/app/api/admin/authorized-verifiers/route.ts](src/app/api/admin/authorized-verifiers/route.ts)
- [src/app/api/admin/verification/route.ts](src/app/api/admin/verification/route.ts)
- [src/app/api/ai/route-optimization/route.ts](src/app/api/ai/route-optimization/route.ts)
- [src/app/api/assistant/route.ts](src/app/api/assistant/route.ts)
- [src/app/api/auth/login/route.ts](src/app/api/auth/login/route.ts)
- [src/app/api/auth/register/route.ts](src/app/api/auth/register/route.ts)
- [src/app/api/auth/logout/route.ts](src/app/api/auth/logout/route.ts)
- [src/app/api/auth/face/status/route.ts](src/app/api/auth/face/status/route.ts)
- [src/app/api/demo/reset/route.ts](src/app/api/demo/reset/route.ts)
- [src/app/api/demo/sih-scenario/route.ts](src/app/api/demo/sih-scenario/route.ts)
- [src/app/api/face-auth/challenge/route.ts](src/app/api/face-auth/challenge/route.ts)
- [src/app/api/face-auth/enroll/route.ts](src/app/api/face-auth/enroll/route.ts)
- [src/app/api/face-auth/remove/route.ts](src/app/api/face-auth/remove/route.ts)
- [src/app/api/face-auth/status/route.ts](src/app/api/face-auth/status/route.ts)
- [src/app/api/face-auth/verify/route.ts](src/app/api/face-auth/verify/route.ts)
- [src/app/api/logistics/verification-assessment/route.ts](src/app/api/logistics/verification-assessment/route.ts)
- [src/app/api/logistics/verification-evidence/route.ts](src/app/api/logistics/verification-evidence/route.ts)
- [src/app/api/logistics/verification-points/route.ts](src/app/api/logistics/verification-points/route.ts)
- [src/app/api/logistics/verification-resolution/route.ts](src/app/api/logistics/verification-resolution/route.ts)
- [src/app/api/logistics/verifications/route.ts](src/app/api/logistics/verifications/route.ts)
- [src/app/api/notifications/route.ts](src/app/api/notifications/route.ts)
- [src/app/api/orders/dispatch/route.ts](src/app/api/orders/dispatch/route.ts)
- [src/app/api/orders/update-status/route.ts](src/app/api/orders/update-status/route.ts)
- [src/components/face-auth/admin-face-capture.tsx](src/components/face-auth/admin-face-capture.tsx)
- [src/contexts/LanguageContext.tsx](src/contexts/LanguageContext.tsx)
- [src/hooks/useAuth.ts](src/hooks/useAuth.ts)
- [src/lib/face-auth/server.ts](src/lib/face-auth/server.ts)
- [src/lib/validation/auth.ts](src/lib/validation/auth.ts)
- [supabase/migrations/028_mandatory_admin_face_authorization.sql](supabase/migrations/028_mandatory_admin_face_authorization.sql)
- [supabase/tests/028_face_admin_authorization_test.sql](supabase/tests/028_face_admin_authorization_test.sql)

Deleted:

- [src/app/settings/security/page.tsx](src/app/settings/security/page.tsx)
- [src/app/settings/layout.tsx](src/app/settings/layout.tsx)
- [src/components/face-auth/face-verification-settings.tsx](src/components/face-auth/face-verification-settings.tsx)

## Validation Results

Passed:

- `npm run test:face-auth` — 10/10
- `npm run test:auth-login` — 12/12
- `npm run test:i18n` — 4/4
- `npm run test:physical-verification` — 6/6
- `npx tsc --noEmit`
- Scoped ESLint
- `npm run build`
- `git diff --check`
- Native PostgreSQL 17.12 privilege and concurrency tests

Not performed:

- Real webcam tests.
- Recognition accuracy or liveness validation.
- Hosted migration application.
- Production deployment.

## Owner Provisioning Commands

Issue a new-admin registration invitation:

```powershell
npm run admin:authorize -- --kind registration --email admin@example.com --ttl-minutes 60
```

Issue initial enrollment authorization for an existing admin:

```powershell
npm run admin:authorize -- --kind initial_enrollment --email admin@example.com --ttl-minutes 60
```

Issue controlled template replacement authorization:

```powershell
npm run admin:authorize -- --kind template_replacement --email admin@example.com --ttl-minutes 60
```

The command prints the token once. Deliver it through a secure out-of-band channel and do not commit it.

## Local Test Commands

```powershell
npm run test:face-auth
npm run test:auth-login
npm run test:i18n
npm run test:physical-verification
npx tsc --noEmit
npx eslint src/app/api/auth src/app/api/face-auth src/app/api/admin src/app/api/logistics src/app/api/orders src/app/api/notifications src/app/api/assistant src/app/api/ai src/app/api/demo src/app/login/page.tsx src/app/register/page.tsx src/components/face-auth src/hooks/useAuth.ts src/lib/face-auth src/contexts/LanguageContext.tsx scripts/provision-admin-authorization.ts scripts/test-face-admin-concurrency.mjs
npm run build
git diff --check
```

Native PostgreSQL test:

```powershell
$env:PATH = 'C:\pg1712\pgsql\bin;' + $env:PATH
$env:SUPABASE_DB_URL = 'postgresql://postgres:test@127.0.0.1:55432/agribridge_face_028'
npm run test:db:face-admin
```

The PostgreSQL test path shown above is for the temporary local 17.12 cluster used during validation and is not a deployment instruction.

## Manual Webcam Tests

1. Register a new admin with a valid owner token and complete three-frame enrollment.
2. Confirm a farmer and buyer registration continue without face controls.
3. Confirm an admin login requires a fresh camera challenge after password validation.
4. Verify no-face, multiple-face, movement mismatch, permission denial, service outage, mismatch, expiry, retry, cancellation, and success states.
5. Confirm camera tracks stop on success, cancellation, route change, and component unmount.
6. Confirm logout prevents subsequent admin API access.
7. Confirm token refresh does not restart facial verification.
8. Confirm an existing admin with no template can enroll only with a valid owner token.
9. Confirm template replacement requires owner authorization and revokes prior grants.
