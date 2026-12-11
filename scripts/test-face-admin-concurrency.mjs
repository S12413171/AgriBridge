import { randomUUID, createHash, randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  validateSupabaseDatabaseTarget,
} from './lib/hosted-test-target.mjs'

const target = validateSupabaseDatabaseTarget(process.env.SUPABASE_DB_URL)
if (target.target !== 'local') {
  throw new Error('FACE-03 concurrency tests are local-only.')
}

const version = spawnSync('psql', ['--version'], { encoding: 'utf8' })
if (version.error) throw new Error('psql was not found.')
if (version.status !== 0) throw new Error('Unable to verify psql.')
if (!/psql \(PostgreSQL\) 17\.12(?:\b|$)/.test(version.stdout.trim())) {
  throw new Error(`Expected native PostgreSQL 17.12; found ${version.stdout.trim()}.`)
}

const childEnv = { ...process.env }
delete childEnv.SUPABASE_DB_URL
delete childEnv.SUPABASE_SERVICE_ROLE_KEY
delete childEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY

const pgEnv = {
  ...childEnv,
  PGHOST: target.host,
  PGPORT: target.port,
  PGUSER: target.user,
  PGPASSWORD: target.password,
  PGDATABASE: target.database,
  PGSSLMODE: target.sslmode,
}

const userId = randomUUID()
const email = `face-028-concurrency-${userId}@invalid.local`
const token = randomBytes(32).toString('hex')
const tokenHash = createHash('sha256').update(token).digest('hex')

function runPsql(command) {
  return spawnSync(
    'psql',
    ['--no-psqlrc', '--set=ON_ERROR_STOP=1', `--dbname=${target.database}`, '--command', command],
    { encoding: 'utf8', env: pgEnv },
  )
}

function spawnPsql(command) {
  return spawn(
    'psql',
    ['--no-psqlrc', '--set=ON_ERROR_STOP=1', `--dbname=${target.database}`, '--command', command],
    { env: pgEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  )
}

function waitForMarker(child, marker, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    let output = ''
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${marker}.`))
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      output += chunk.toString()
      if (output.includes(marker)) {
        clearTimeout(timeout)
        resolve()
      }
    })
    child.stderr.on('data', (chunk) => {
      output += chunk.toString()
    })
    child.once('exit', (code) => {
      clearTimeout(timeout)
      if (code !== 0) reject(new Error(output || 'psql process failed.'))
    })
  })
}

function waitForExit(child) {
  return new Promise((resolve) => {
    child.once('exit', (code) => resolve(code ?? 1))
  })
}

try {
  const setup = runPsql(`
    BEGIN;
    INSERT INTO public.users (id,email,password_hash,role,is_verified)
    VALUES ('${userId}','${email}','','admin',FALSE);
    INSERT INTO public.admin_authorizations (kind,token_hash,target_email,expires_at)
    VALUES ('registration','${tokenHash}','${email}',NOW()+INTERVAL '1 hour');
    SELECT public.reserve_admin_registration_authorization(
      '${tokenHash}','${email}','${userId}',NOW()
    );
    INSERT INTO public.face_verification_templates (
      user_id,encrypted_template,encryption_nonce,encryption_tag,
      encryption_key_version,model_version,consent_version,consented_at
    )
    VALUES (
      '${userId}',decode('01','hex'),decode('${'02'.repeat(12)}','hex'),
      decode('${'03'.repeat(16)}','hex'),'v1','buffalo_l-onnx-v1',
      'face-consent-v1',NOW()
    );
    COMMIT;
  `)
  if (setup.status !== 0) throw new Error(setup.stderr || setup.stdout || 'Failed to seed concurrency test.')

  const firstCommand = `
    BEGIN;
    SELECT public.complete_admin_face_enrollment('${tokenHash}','${userId}',NOW());
    SELECT 'FACE_028_LOCKED';
    SELECT pg_sleep(2);
    COMMIT;
  `
  const secondCommand = `
    BEGIN;
    SELECT public.complete_admin_face_enrollment('${tokenHash}','${userId}',NOW());
    COMMIT;
  `

  const first = spawnPsql(firstCommand)
  await waitForMarker(first, 'FACE_028_LOCKED')
  const second = spawnPsql(secondCommand)

  const [firstCode, secondCode] = await Promise.all([
    waitForExit(first),
    waitForExit(second),
  ])
  if (firstCode !== 0) throw new Error('First invitation consumption did not succeed.')
  if (secondCode === 0) throw new Error('Second concurrent invitation consumption unexpectedly succeeded.')

  console.log('FACE-03 concurrent invitation consumption: PASS')
} finally {
  const cleanup = runPsql(`
    DELETE FROM public.admin_authorizations WHERE token_hash = '${tokenHash}';
    DELETE FROM public.face_verification_templates WHERE user_id = '${userId}';
    DELETE FROM public.users WHERE id = '${userId}';
  `)
  if (cleanup.status !== 0) {
    console.error(cleanup.stderr || cleanup.stdout || 'FACE-03 concurrency cleanup failed.')
  }
}
