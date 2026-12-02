import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HOSTED_TEST_PROJECT_REF,
  validateSupabaseDatabaseTarget,
  validateSupabaseTestTarget,
} from './lib/hosted-test-target.mjs'

test('allows local Supabase without hosted authorization', () => {
  assert.equal(
    validateSupabaseTestTarget('http://127.0.0.1:54321', {}),
    'local',
  )
})

test('rejects hosted Supabase by default', () => {
  assert.throws(
    () => validateSupabaseTestTarget(`https://${HOSTED_TEST_PROJECT_REF}.supabase.co`, {}),
    /Hosted testing is disabled/,
  )
})

test('allows only the explicitly approved hosted project', () => {
  assert.equal(
    validateSupabaseTestTarget(`https://${HOSTED_TEST_PROJECT_REF}.supabase.co`, {
      SUPABASE_ALLOW_HOSTED_TESTING: 'true',
      SUPABASE_EXPECTED_PROJECT_REF: HOSTED_TEST_PROJECT_REF,
    }),
    'hosted-testing',
  )
})

test('rejects wrong project references and lookalike hosts', () => {
  const env = {
    SUPABASE_ALLOW_HOSTED_TESTING: 'true',
    SUPABASE_EXPECTED_PROJECT_REF: 'another-project',
  }
  assert.throws(
    () => validateSupabaseTestTarget(`https://${HOSTED_TEST_PROJECT_REF}.supabase.co`, env),
    /SUPABASE_EXPECTED_PROJECT_REF/,
  )
  assert.throws(
    () => validateSupabaseTestTarget(`https://${HOSTED_TEST_PROJECT_REF}.supabase.co.evil`, {
      SUPABASE_ALLOW_HOSTED_TESTING: 'true',
      SUPABASE_EXPECTED_PROJECT_REF: HOSTED_TEST_PROJECT_REF,
    }),
    /does not match/,
  )
})

test('requires hosted opt-in and project ref for hosted database URLs', () => {
  const databaseUrl = `postgresql://postgres:example-password@db.${HOSTED_TEST_PROJECT_REF}.supabase.co:5432/postgres?sslmode=require`
  assert.throws(
    () => validateSupabaseDatabaseTarget(databaseUrl, {}),
    /Hosted testing is disabled/,
  )
  assert.equal(
    validateSupabaseDatabaseTarget(databaseUrl, {
      SUPABASE_ALLOW_HOSTED_TESTING: 'true',
      SUPABASE_EXPECTED_PROJECT_REF: HOSTED_TEST_PROJECT_REF,
    }).target,
    'hosted-testing',
  )
})

test('allows local database connections without hosted authorization', () => {
  const target = validateSupabaseDatabaseTarget(
    'postgresql://postgres:local-password@localhost:54322/postgres',
    {},
  )
  assert.equal(target.target, 'local')
  assert.equal(target.host, 'localhost')
})

test('rejects hosted database URLs with a different project or insecure transport', () => {
  const auth = {
    SUPABASE_ALLOW_HOSTED_TESTING: 'true',
    SUPABASE_EXPECTED_PROJECT_REF: HOSTED_TEST_PROJECT_REF,
  }
  assert.throws(
    () => validateSupabaseDatabaseTarget('postgresql://postgres:example-password@db.other.supabase.co:5432/postgres?sslmode=require', auth),
    /does not securely match/,
  )
  assert.throws(
    () => validateSupabaseDatabaseTarget(`postgresql://postgres:example-password@db.${HOSTED_TEST_PROJECT_REF}.supabase.co:5432/postgres`, auth),
    /does not securely match/,
  )
})

test('validates the hosted pooler project identity', () => {
  const target = validateSupabaseDatabaseTarget(
    'postgresql://postgres.btcfpfmiyuwqkxltimin:example-password@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require',
    {
      SUPABASE_ALLOW_HOSTED_TESTING: 'true',
      SUPABASE_EXPECTED_PROJECT_REF: HOSTED_TEST_PROJECT_REF,
    },
  )
  assert.equal(target.target, 'hosted-testing')
  assert.equal(target.sslmode, 'require')
})
