import { NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'

export async function GET() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only administrators can view authorized verifiers.' }, { status: 403 })
  }

  const { data, error } = await getSupabaseAdmin()
    .from('users')
    .select('id,email')
    .eq('role', 'admin')
    .order('email')
  if (error) {
    console.error('Authorized verifier listing failed:', { code: error.code, message: error.message })
    return NextResponse.json({ error: 'Unable to load authorized administrators.' }, { status: 503 })
  }

  return NextResponse.json(data)
}
