import { createClient } from '@supabase/supabase-js'
import { isDeepStrictEqual } from 'node:util'
import { validateSupabaseTestTarget } from './lib/hosted-test-target.mjs'

const accounts = [
  { email: 'farmer1@demo.com', role: 'farmer', reset: false },
  { email: 'farmer2@demo.com', role: 'farmer', reset: true },
  { email: 'farmer3@demo.com', role: 'farmer', reset: true },
  { email: 'buyer1@demo.com', role: 'buyer', reset: false },
  { email: 'buyer2@demo.com', role: 'buyer', reset: true },
  { email: 'admin@demo.com', role: 'admin', reset: false },
]

async function findUsersByEmail(supabase, emails) {
  const found = new Map()
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error('Unable to list existing Auth users.')
    for (const user of data.users) {
      const email = user.email?.toLowerCase()
      if (emails.has(email)) {
        if (found.has(email)) throw new Error(`Duplicate Auth account for ${email}.`)
        found.set(email, user)
      }
    }
    if (data.users.length < 1000) return found
  }
}

async function getProfile(supabase, email) {
  const { data, error } = await supabase
    .from('users')
    .select('id,email,role')
    .eq('email', email)
    .maybeSingle()
  if (error) throw new Error(`Unable to verify the existing profile for ${email}.`)
  return data
}

function preservedAuthFields(user) {
  return {
    id: user.id,
    email: user.email,
    email_confirmed_at: user.email_confirmed_at,
    user_metadata: user.user_metadata,
    app_metadata: user.app_metadata,
  }
}

async function main() {
  if (process.argv[2] !== '--approve-targeted-recovery') {
    throw new Error('Explicit approval flag is required to reset only the three named accounts.')
  }

  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const existingPassword = process.env.DEMO_TEST_PASSWORD
  const recoveryPassword = process.env.AGRIBRIDGE_TARGETED_RECOVERY_PASSWORD
  if (!url || !serviceKey || !anonKey || !existingPassword || !recoveryPassword || recoveryPassword.length < 12) {
    throw new Error('Required local Supabase configuration is missing or invalid.')
  }
  validateSupabaseTestTarget(url)

  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const login = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const byEmail = await findUsersByEmail(admin, new Set(accounts.map(({ email }) => email)))
  const baseline = new Map()

  for (const account of accounts) {
    const authUser = byEmail.get(account.email)
    const profile = await getProfile(admin, account.email)
    if (!authUser || !profile || profile.id !== authUser.id || profile.role !== account.role) {
      throw new Error(`Preflight failed for ${account.email}; no passwords were changed.`)
    }
    if (account.reset && !authUser.email_confirmed_at) {
      throw new Error(`Preflight failed: ${account.email} is not confirmed; no passwords were changed.`)
    }
    baseline.set(account.email, {
      auth: preservedAuthFields(authUser),
      profile: { id: profile.id, role: profile.role },
    })
  }

  for (const account of accounts.filter(({ reset }) => reset)) {
    const authUser = byEmail.get(account.email)
    const { data, error } = await admin.auth.admin.updateUserById(authUser.id, { password: recoveryPassword })
    if (error || data.user?.id !== authUser.id) {
      throw new Error(`Password-only recovery failed for ${account.email}.`)
    }
  }

  const updatedUsers = await findUsersByEmail(admin, new Set(accounts.map(({ email }) => email)))
  for (const account of accounts) {
    const expected = baseline.get(account.email)
    const authUser = updatedUsers.get(account.email)
    const profile = await getProfile(admin, account.email)
    if (
      !authUser
      || !isDeepStrictEqual(preservedAuthFields(authUser), expected.auth)
      || !isDeepStrictEqual({ id: profile?.id, role: profile?.role }, expected.profile)
    ) {
      throw new Error(`Account identity, metadata, or profile changed unexpectedly for ${account.email}.`)
    }
  }

  for (const account of accounts) {
    const password = account.reset ? recoveryPassword : existingPassword
    const { data, error } = await login.auth.signInWithPassword({ email: account.email, password })
    if (error || data.user?.id !== baseline.get(account.email).auth.id) {
      throw new Error(`Individual login verification failed for ${account.email}.`)
    }
    console.log(`PASS ${account.email}: authenticated; existing profile ID and role preserved.`)
  }
}

main().catch((error) => {
  const secrets = [
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.DEMO_TEST_PASSWORD,
    process.env.AGRIBRIDGE_TARGETED_RECOVERY_PASSWORD,
  ].filter(Boolean)
  let message = error instanceof Error ? error.message : 'Unknown recovery error'
  for (const secret of secrets) message = message.split(secret).join('[REDACTED]')
  console.error(`Targeted demo account recovery failed: ${message}`)
  process.exitCode = 1
})
