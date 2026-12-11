import { NextRequest, NextResponse } from 'next/server'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

export async function GET() {
  const authorization = await getAdminFaceAuthorization()
  if (!authorization.identity) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status })
  }

  const [usersResult, farmersResult] = await Promise.all([
    getSupabaseAdmin()
      .from('users')
      .select('id,email,role,is_verified,created_at')
      .order('created_at', { ascending: false }),
    getSupabaseAdmin()
      .from('farmers')
      .select('id,user_id,name,type,verification_status,total_earnings,rating,total_orders,created_at')
      .order('created_at', { ascending: false }),
  ])

  if (usersResult.error || farmersResult.error) {
    console.error('Failed to load admin verification data:', usersResult.error || farmersResult.error)
    return NextResponse.json({ error: 'Failed to load verification data' }, { status: 500 })
  }

  return NextResponse.json({ users: usersResult.data, farmers: farmersResult.data })
}

export async function POST(request: NextRequest) {
  const authorization = await getAdminFaceAuthorization()
  if (!authorization.identity) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status })
  }

  const body: unknown = await request.json()
  if (
    typeof body !== 'object' ||
    body === null ||
    !('subject_type' in body) ||
    !['farmer', 'user'].includes(String(body.subject_type)) ||
    !('subject_id' in body) ||
    typeof body.subject_id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.subject_id) ||
    !('status' in body) ||
    !['verified', 'rejected', 'pending'].includes(String(body.status))
  ) {
    return NextResponse.json({ error: 'A valid subject_type, subject_id, and status are required' }, { status: 400 })
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('admin_set_verification', {
    p_subject_type: String(body.subject_type),
    p_subject_id: body.subject_id,
    p_status: String(body.status),
  })

  if (error) {
    const message = error.message || 'Failed to update verification'
    const status = message.includes('FORBIDDEN') ? 403 :
      message.includes('NOT_FOUND') || message.includes('INVALID') ? 400 : 500
    return NextResponse.json({ error: message }, { status })
  }

  return NextResponse.json(data)
}
