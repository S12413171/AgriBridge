import { loadEnvConfig } from '@next/env'
import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { hashAdminAuthorizationToken } from '../src/lib/face-auth/authorization'
import { getSupabaseAdmin } from '../src/lib/supabase/admin'

export async function main() {
  loadEnvConfig(process.cwd())

  const { values } = parseArgs({
    options: {
      kind: { type: 'string' },
      email: { type: 'string' },
      'ttl-minutes': { type: 'string', default: '60' },
    },
  })

  const kind = values.kind
  const email = values.email?.trim().toLowerCase()
  const ttlMinutes = Number(values['ttl-minutes'])

  if (!kind || !['registration', 'initial_enrollment', 'template_replacement'].includes(kind)) {
    throw new Error('Use --kind registration|initial_enrollment|template_replacement')
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Provide --email for the intended administrator.')
  }
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 5 || ttlMinutes > 1440) {
    throw new Error('--ttl-minutes must be an integer from 5 through 1440.')
  }

  const admin = getSupabaseAdmin()
  const { data: profile, error: profileError } = await admin
    .from('users')
    .select('id,role')
    .eq('email', email)
    .maybeSingle()
  if (profileError) throw new Error('Unable to look up the intended administrator.')

  if (kind === 'registration') {
    if (profile) throw new Error('Registration authorization requires an email without an existing account.')
  } else if (!profile || profile.role !== 'admin') {
    throw new Error('Initial enrollment and template replacement require an existing admin account.')
  }

  const token = randomBytes(32).toString('hex')
  const tokenHash = hashAdminAuthorizationToken(token)
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString()

  const { data: authorization, error } = await admin
    .from('admin_authorizations')
    .insert({
      kind,
      token_hash: tokenHash,
      target_email: kind === 'registration' ? email : null,
      target_user_id: kind === 'registration' ? null : profile?.id,
      expires_at: expiresAt,
    })
    .select('id')
    .single()
  if (error || !authorization?.id) {
    throw new Error('Unable to issue the admin authorization.')
  }

  console.log(`Authorization kind: ${kind}`)
  console.log(`Expires at: ${expiresAt}`)
  console.log('One-time token (store securely; it will not be shown again):')
  console.log(token)
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Unable to issue the admin authorization.')
    process.exitCode = 1
  })
}
