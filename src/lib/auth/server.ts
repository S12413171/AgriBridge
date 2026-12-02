import { createClient } from '@/lib/supabase/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'

export type TrustedRole = 'farmer' | 'buyer' | 'admin'

export async function getAuthenticatedIdentity() {
  const supabase = await createClient()
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  if (error || !user) {
    return null
  }

  const { data: profile, error: profileError } = await getSupabaseAdmin()
    .from('users')
    .select('role,is_verified')
    .eq('id', user.id)
    .maybeSingle()

  if (profileError) {
    console.error('Authenticated user profile lookup failed:', { code: profileError.code, message: profileError.message })
    throw new Error('Unable to verify the authenticated user profile.')
  }
  if (!profile || !['farmer', 'buyer', 'admin'].includes(profile.role)) {
    return null
  }

  return {
    userId: user.id,
    email: user.email || '',
    role: profile.role as TrustedRole,
    isVerified: Boolean(profile.is_verified),
  }
}
