import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

const dbUrl = process.env.SUPABASE_DB_URL || ''
const localUrl = /^postgres(?:ql)?:\/\/[^/]+@(?:127\.0\.0\.1|localhost)(:\d+)?\/[^?]+/i.test(dbUrl)
if (!localUrl) {
  console.error('REFUSED: SUPABASE_DB_URL must point to a disposable localhost PostgreSQL database.')
  process.exit(2)
}

const migrations = [
  '013_order_references_lifecycle_and_logistics.sql',
  '014_dispatch_route_snapshots.sql',
  '015_physical_consignment_verification.sql',
]

for (const migration of migrations) {
  const sql = await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8')
  const result = spawnSync('psql', [dbUrl, '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0) {
    console.error(`Migration runtime validation failed: ${migration}`)
    console.error(result.stderr || result.stdout)
    process.exit(result.status || 1)
  }
}

const testResult = spawnSync(
  'psql',
  [dbUrl, '-v', 'ON_ERROR_STOP=1', '-f', 'supabase/tests/015_logistics_verification_runtime.sql'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
)
if (testResult.status !== 0) {
  console.error(testResult.stderr || testResult.stdout)
  process.exit(testResult.status || 1)
}
console.log('Disposable local logistics SQL runtime validation passed.')
