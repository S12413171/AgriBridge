import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  validateSupabaseDatabaseTarget,
} from './lib/hosted-test-target.mjs'

const testFiles = {
  security: new URL('../supabase/tests/005_database_security_test.sql', import.meta.url),
  'seed-idempotency': new URL('../supabase/tests/006_seed_idempotency_test.sql', import.meta.url),
  'atomic-order': new URL('../supabase/tests/011_atomic_order_regression_test.sql', import.meta.url),
  'face-admin': new URL('../supabase/tests/028_face_admin_authorization_test.sql', import.meta.url),
  'face-template-integrity': new URL('../supabase/tests/029_admin_face_template_integrity_test.sql', import.meta.url),
}

const testName = process.argv[2]
const testFile = testFiles[testName]
if (!testFile || process.argv.length !== 3) {
  throw new Error('Choose exactly one SQL test: security, seed-idempotency, atomic-order, face-admin, or face-template-integrity.')
}

const target = validateSupabaseDatabaseTarget(process.env.SUPABASE_DB_URL)
if (['atomic-order', 'face-admin', 'face-template-integrity'].includes(testName) && target.target !== 'local') {
  throw new Error(`${testName} regression tests are local-only and will not connect to a hosted database.`)
}
const childEnv = { ...process.env }
delete childEnv.SUPABASE_DB_URL
delete childEnv.SUPABASE_SERVICE_ROLE_KEY
delete childEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY
delete childEnv.DEMO_TEST_PASSWORD

const version = spawnSync('psql', ['--version'], {
  encoding: 'utf8',
  env: childEnv,
})
if (version.error) {
  throw new Error('psql was not found. Install or provide a user-scoped PostgreSQL client before running SQL tests.')
}
if (version.status !== 0) {
  throw new Error('Unable to verify the psql executable.')
}

const result = spawnSync(
  'psql',
  [
    '--no-psqlrc',
    '--set=ON_ERROR_STOP=1',
    `--dbname=${target.database}`,
    `--file=${fileURLToPath(testFile)}`,
  ],
  {
    env: {
      ...childEnv,
      PGHOST: target.host,
      PGPORT: target.port,
      PGUSER: target.user,
      PGPASSWORD: target.password,
      PGDATABASE: target.database,
      PGSSLMODE: target.sslmode,
    },
    stdio: 'inherit',
  },
)

if (result.error) {
  throw new Error('Unable to start psql.')
}
if (result.status !== 0) {
  process.exitCode = result.status ?? 1
}
