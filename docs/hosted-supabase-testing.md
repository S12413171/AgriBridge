# Hosted Supabase development and test safety

The hosted test helpers are restricted to the approved development project
`btcfpfmiyuwqkxltimin`. They reject hosted targets by default. Local Supabase
loopback URLs remain available without hosted authorization.

## Environment variables

- `NEXT_PUBLIC_SUPABASE_URL`: Supabase project URL used by Next.js.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`: public/anon key used by browser and user-authenticated clients.
- `SUPABASE_SERVICE_ROLE_KEY`: server-only administrative key; never expose it to browser code or commit it.
- `SUPABASE_URL`: optional alias for `NEXT_PUBLIC_SUPABASE_URL` in the Node scripts.
- `DEMO_TEST_PASSWORD`: test-only password (at least 12 characters) used to create/reset the six demo Auth accounts and sign in for concurrency checks.
- `SUPABASE_ALLOW_HOSTED_TESTING`: must be exactly `true` to authorize hosted test scripts; otherwise leave `false`.
- `SUPABASE_EXPECTED_PROJECT_REF`: must be exactly `btcfpfmiyuwqkxltimin` for hosted tests. It must be empty/unset for local tests.
- `SUPABASE_DB_URL`: PostgreSQL connection URI used by the SQL-test runner. Hosted connections must use the exact approved project host (or its Supavisor pooler identity) and `sslmode=require`.
- `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_APP_NAME`, `DEMAND_FORECASTING_SERVICE_URL`, and `ROUTE_OPTIMIZATION_SERVICE_URL` configure the app as shown in `.env.example`; the AI service URLs default to localhost if omitted.

The Auth seeder and concurrency test validate the Supabase API URL before any
write. Hosted runs require both hosted authorization variables and an exact
match to the approved project. The SQL test runner independently validates the
database connection target before launching `psql`. Keep actual values in an
ignored local env file or process environment; do not put credentials in this
document or `.env.example`.

The Auth seeder is repeatable: it creates missing Auth users, sets the test
password for existing confirmed demo users, calls the restricted
`link_demo_auth_identity` RPC, and verifies that each Auth UUID matches the
corresponding `public.users.id` and expected role.

## Testing sequence

Run all remote commands only after confirming the Supabase project shown by
the CLI is the approved development project. These commands are instructions,
not executed as part of this change.

```powershell
Set-Location 'D:\AgriBridge\AgriBridge'
& '.\node_modules\.bin\supabase.cmd' migration list --remote=btcfpfmiyuwqkxltimin
& '.\node_modules\.bin\supabase.cmd' db push --dry-run --remote=btcfpfmiyuwqkxltimin
```

After reviewing the dry run and confirming the target project, apply pending
migrations explicitly:

```powershell
& '.\node_modules\.bin\supabase.cmd' db push --remote=btcfpfmiyuwqkxltimin
```

Set these variables in the current PowerShell session from your secret
manager or Supabase dashboard values. Node scripts read process environment
variables and do not automatically load Next.js `.env.local`. Do not print or
paste credential values into logs:

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = '<project-url>'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = '<anon-key>'
$env:SUPABASE_SERVICE_ROLE_KEY = '<service-role-key>'
$env:DEMO_TEST_PASSWORD = '<unique-test-only-password-at-least-12-characters>'
$env:SUPABASE_ALLOW_HOSTED_TESTING = 'true'
$env:SUPABASE_EXPECTED_PROJECT_REF = 'btcfpfmiyuwqkxltimin'
$env:SUPABASE_DB_URL = '<postgres-connection-uri-with-sslmode=require>'
```

Then seed the demo Auth identities and run only on the dedicated
development/testing project:

```powershell
node scripts/seed-demo-auth.mjs
npm run test:db:security
npm run test:db:seed-idempotency
npm run test:security:concurrency
```

`test:db:seed-idempotency` writes missing demo seed records and commits; the
concurrency test creates and removes temporary rows and restores buyer counts.
Use a dedicated disposable testing database, never production. The security
SQL test wraps its changes in a transaction and rolls them back.

The SQL tests use psql commands such as `\gset` and `\ir`, so the SQL editor
and PostgREST are not compatible runners. The repository currently does not
bundle `psql`; install or provide a trusted user-scoped PostgreSQL client
before running the SQL test commands. No system-wide installation is needed.
