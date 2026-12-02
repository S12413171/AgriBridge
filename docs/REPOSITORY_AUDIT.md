# AgriBridge Repository Audit

Audit date: 2026-10-19

## Scope and baseline

The project is located at `D:\AgriBridge\AgriBridge`. The supplied workspace does not contain a `.git` directory, and Git reports that it is not a repository. Consequently, there is no reliable way to distinguish pre-existing local edits from edits made during this audit or to restore a prior version. No existing files were deleted.

The root contains an npm lockfile and installed `node_modules`; the package manager is npm. No package manifests or lockfiles were changed.

## Architecture and important directories

- `src/app/`: Next.js App Router pages and API routes.
- `src/components/`: shared, marketplace, notification, motion, and AI UI.
- `src/hooks/`, `src/contexts/`: client-side auth, user, language, and theme state.
- `src/lib/`: Supabase clients, validation, and in-memory demo data.
- `src/services/matching/`: supplier matching logic.
- `src/types/`: database, API, and order types.
- `supabase/migrations/`: PostgreSQL schema, RLS policies, and demo seed data.
- `python-services/demand-forecasting/`: FastAPI demo forecast service.
- `python-services/route-optimization/`: FastAPI heuristic route service.
- `public/images/`: existing logo, produce, and hero image assets. Assets were preserved.
- `scratch/`: existing browser and API verification scripts. Scripts were preserved.

The verified stack is Next.js 16.3.5, React 19.2.8, TypeScript, Tailwind CSS 4, Supabase PostgreSQL/Auth, npm, and two Python/FastAPI services. Python service logic currently uses demo algorithms; it is not evidence of a trained model.

## Existing capabilities

The repository contains marketplace, farmer, buyer, and admin pages; supplier matching; orders and inventory APIs; login/register APIs; notification UI/API; demo reset and SIH scenario APIs; demand forecasting; route optimization; English/Hindi UI; and PostgreSQL migrations with RLS policies.

Several capabilities have both in-memory demo and Supabase code paths. Demo records use identifiers such as `buyer1`, `farmer1`, and `prod1`; the SQL schema declares these identifiers as UUIDs. Do not treat the demo data as proof that a connected Supabase database is configured or that a production transaction was persisted.

## Pre-cleanup findings and material risks

1. **Order creation is not atomic.** `src/app/api/orders/create/route.ts` inserts an order before validating all products and stock, inserts order items separately, updates inventory later, and does not roll back earlier writes on a later failure. It trusts client-supplied buyer/product/farmer IDs, unit prices, and quantities. Any database exception can enter an in-memory fallback and return a successful-looking response.
2. **Order status updates have similar risks.** `src/app/api/orders/update-status/route.ts` accepts caller-supplied order ID/status, uses independent writes for status and inventory restoration, and falls back to in-memory orders on database errors. It does not establish the caller's role or ownership.
3. **API identity/authorization is not consistently server-verified.** Client pages send IDs in request bodies or query parameters; the general Supabase client is initialized with the anon key rather than a request-bound authenticated session. Client-side demo sessions are stored in local storage and are not server-verifiable authorization. Existing RLS policies do not replace explicit verification for service-role operations.
4. **Migration/seed identifiers do not match.** `001_initial_schema.sql` declares entity IDs as UUIDs, but `003_seed_data.sql` inserts text IDs such as `farmer1`, `buyer1`, and `prod1` into those columns. The seed migration therefore needs a reviewed schema/data correction before it can be relied on in a fresh database. It was not applied or modified during this audit.
5. **The schema requires application-level validation.** Product quantities have a strict `quantity > 0` check, while inventory decrementing to zero is represented by `is_available = false`; a zero-stock update would conflict with the current table constraint unless the data model is deliberately adjusted.
6. **Demo fallbacks can be mistaken for persistence.** Order creation/status routes and AI endpoints may return demo results when their backing service or database fails. The marketplace UI also has code paths that present success after unsuccessful HTTP calls. Do not use these fallbacks as production transaction guarantees.
7. **Python forecast edge case.** A one-day forecast previously divided by an empty first-half slice. The computation now uses non-empty slices. Client validation errors from the forecast and route service are also re-raised as their original HTTP errors rather than being rewritten as 500 responses. Route input now validates coordinate bounds and positive pickup quantity/capacity.
8. **Lint is not clean.** `npm run lint` reports 33 errors and 50 warnings. Errors include CommonJS `require()` in `scratch/` and React Hooks/compiler diagnostics in application files, including synchronous state changes inside effects and ref access during render. These were not hidden or suppressed.
9. **Documentation needs a migration/auth review.** Existing `README.md`, `SETUP.md`, and `AGENTS.md` contain demo/setup statements that should not be used to infer production readiness; see [SETUP_AND_RUN.md](./SETUP_AND_RUN.md) for safe local setup notes.
10. **Git baseline is unavailable.** No status/diff or tracked-file check was possible. This is why cleanup was conservative and no uncertain files were removed.

## Checks that are available

- `npm run lint`: available; currently fails with the diagnostics summarized above.
- `npx tsc --noEmit`: available; passed during the audit.
- `npm run build`: available; passed during the audit.
- There is no `test` script in `package.json`, and no established unit-test runner was found.
- Python syntax can be checked without writing bytecode using:
  `python -c "import ast,pathlib; files=list(pathlib.Path('python-services').rglob('*.py')); [ast.parse(p.read_text(encoding='utf-8'), filename=str(p)) for p in files]; print(f'Python syntax OK: {len(files)} files')"`
- Supabase-dependent flows need a configured, isolated development project. No credentials or database were used during this audit.

## Safe changes made

- Corrected the app-name placeholder in `.env.example` to `AgriBridge`.
- Added standard Python bytecode/cache and virtual-environment ignores to `.gitignore`; existing cache directories were left untouched because no Git baseline is available.
- Fixed one-day forecast aggregation in the demand service.
- Preserved HTTP validation errors from both Python service endpoints; added range validation for route coordinates and positive pickup quantity/capacity.
- Added audit, cleanup, setup, and future-gap documentation.
- No files were removed and no dependencies or database migrations were changed.

## Work that remains blocked pending a coordinated design

Order safety requires a reviewed server-side identity strategy, an atomic PostgreSQL transaction/RPC, and a migration tested against the actual schema. The seed IDs and demo IDs currently conflict with UUID columns, while the frontend's demo identity is local-storage-only. Changing one piece without resolving the others could break the running demo or create an insecure transaction path. Do not apply the existing seed migration to a valuable database until its identifier mismatch has been resolved and tested on a disposable project.
