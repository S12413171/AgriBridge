import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { validateSupabaseDatabaseTarget } from './lib/hosted-test-target.mjs'

const target = validateSupabaseDatabaseTarget(process.env.SUPABASE_DB_URL)
if (target.target !== 'local') {
  throw new Error('Atomic order concurrency tests are local-only and will not connect to a hosted database.')
}

const version = spawnSync('psql', ['--version'], { encoding: 'utf8' })
if (version.error || version.status !== 0) {
  throw new Error('psql was not found or could not be started.')
}

const childEnv = { ...process.env }
delete childEnv.SUPABASE_DB_URL
delete childEnv.SUPABASE_SERVICE_ROLE_KEY
delete childEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY
delete childEnv.DEMO_TEST_PASSWORD
Object.assign(childEnv, {
  PGHOST: target.host,
  PGPORT: target.port,
  PGUSER: target.user,
  PGPASSWORD: target.password,
  PGDATABASE: target.database,
  PGSSLMODE: target.sslmode,
})

const buyerUserId = 'b456e789-0123-4567-8901-234567890123'
const productId = '30000000-0000-4000-8000-000000000001'
const requests = Array.from({ length: 4 }, (_, index) => {
  const key = `atomic-concurrency-${index}-${randomUUID()}`
  const sql = [
    'BEGIN',
    'SET LOCAL ROLE authenticated',
    `SELECT set_config('request.jwt.claim.sub', '${buyerUserId}', TRUE)`,
    `SELECT public.create_marketplace_order('[{"product_id":"${productId}","quantity":50}]'::JSONB, NULL, NULL, NULL, 'Local concurrency regression', '${key}')`,
    'SELECT pg_catalog.pg_sleep(0.2)',
    'ROLLBACK',
  ].join('; ')

  return new Promise((resolve, reject) => {
    const child = spawn('psql', [
      '--no-psqlrc',
      '--set=ON_ERROR_STOP=1',
      `--dbname=${target.database}`,
      `--command=${sql}`,
    ], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })

    let output = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    child.on('error', () => reject(new Error('Unable to start a local psql concurrency worker.')))
    child.on('close', code => {
      if (code !== 0) {
        reject(new Error(`A concurrent authenticated order transaction failed (exit ${code}):\n${output}`))
        return
      }
      resolve()
    })
  })
})

await Promise.all(requests)
console.log('Concurrency regression passed: four authenticated same-buyer order transactions completed without deadlock; all writes were rolled back.')
