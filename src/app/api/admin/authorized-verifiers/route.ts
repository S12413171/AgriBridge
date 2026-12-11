import { NextResponse } from 'next/server'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'

export async function GET() {
  const authorization = await getAdminFaceAuthorization()
  if (!authorization.identity) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status })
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
