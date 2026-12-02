import { createClient } from '@supabase/supabase-js'
import { validateSupabaseTestTarget } from './lib/hosted-test-target.mjs'

const demoAccounts = [
  { email: 'farmer1@demo.com', role: 'farmer' },
  { email: 'farmer2@demo.com', role: 'farmer' },
  { email: 'farmer3@demo.com', role: 'farmer' },
  { email: 'buyer1@demo.com', role: 'buyer' },
  { email: 'buyer2@demo.com', role: 'buyer' },
  { email: 'admin@demo.com', role: 'admin' },
]

async function findAuthUserByEmail(supabase, email) {
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw error

    const user = data.users.find((candidate) => candidate.email?.toLowerCase() === email)
    if (user) return user
    if (data.users.length < 1000) return null
  }
}

async function main() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const demoPassword = process.env.DEMO_TEST_PASSWORD

  if (!supabaseUrl || !serviceRoleKey || !demoPassword || demoPassword.length < 12) {
    throw new Error('Set a Supabase URL, SUPABASE_SERVICE_ROLE_KEY, and a DEMO_TEST_PASSWORD of at least 12 characters.')
  }

  validateSupabaseTestTarget(supabaseUrl)

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  for (const account of demoAccounts) {
    const userMetadata = {
      display_name: account.email.split('@')[0],
      ...(account.role === 'admin' ? {} : { role: account.role }),
    }
    const appMetadata = {
      agribridge_provisioner: 'seed-demo-auth',
      marketplace_role: account.role,
    }
    const { data: publicUser, error: profileError } = await supabase
      .from('users')
      .select('id,role')
      .eq('email', account.email)
      .maybeSingle()

    if (profileError) throw profileError
    if (!publicUser || publicUser.role !== account.role) {
      throw new Error(`Missing or mismatched public demo profile for ${account.email}; run the demo SQL seed first.`)
    }

    let authUser = await findAuthUserByEmail(supabase, account.email)
    if (!authUser) {
      const { data, error } = await supabase.auth.admin.createUser({
        email: account.email,
        password: demoPassword,
        email_confirm: true,
        user_metadata: userMetadata,
        app_metadata: appMetadata,
      })
      if (error) throw error
      authUser = data.user
      if (!authUser) throw new Error(`Supabase Auth did not return the created demo user for ${account.email}.`)
    } else {
      if (!authUser.email_confirmed_at) {
        throw new Error(`Demo Auth account ${account.email} must be confirmed before seeding.`)
      }

      const { data, error } = await supabase.auth.admin.updateUserById(authUser.id, {
        password: demoPassword,
        app_metadata: appMetadata,
      })
      if (error) throw error
      authUser = data.user
      if (!authUser) throw new Error(`Supabase Auth did not return the updated demo user for ${account.email}.`)
    }

    const { error: linkError } = await supabase.rpc('link_demo_auth_identity', {
      p_email: account.email,
      p_auth_user_id: authUser.id,
    })
    if (linkError) throw linkError

    const { data: linkedUser, error: linkedUserError } = await supabase
      .from('users')
      .select('id,role')
      .eq('email', account.email)
      .maybeSingle()

    if (linkedUserError) throw linkedUserError
    if (linkedUser?.id !== authUser.id || linkedUser.role !== account.role) {
      throw new Error(`Auth identity link verification failed for ${account.email}.`)
    }

    console.log(`Linked demo Auth account ${account.email}.`)
  }
}

main().catch((error) => {
  const secrets = [
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.DEMO_TEST_PASSWORD,
  ].filter(Boolean)
  let message = error instanceof Error ? error.message : 'Unknown error'
  for (const secret of secrets) {
    message = message.split(secret).join('[REDACTED]')
  }

  console.error(`Demo Auth seeding failed: ${message}`)
  process.exitCode = 1
})
