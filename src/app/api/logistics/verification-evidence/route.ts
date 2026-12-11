import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const evidenceBucket = 'agribridge-consignments'

export async function GET(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin' && identity.role !== 'buyer') {
    return NextResponse.json({ error: 'Only the order buyer or an administrator can view verification evidence.' }, { status: 403 })
  }
  if (identity.role === 'admin') {
    const authorization = await getAdminFaceAuthorization()
    if (!authorization.identity) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }
  }
  const orderId = request.nextUrl.searchParams.get('order_id')
  const verificationId = request.nextUrl.searchParams.get('verification_id')
  if (!orderId || !uuidPattern.test(orderId) || !verificationId || !uuidPattern.test(verificationId)) {
    return NextResponse.json({ error: 'Valid order and verification identifiers are required.' }, { status: 400 })
  }
  const supabase = await createClient()
  const { data: record, error: recordError } = await supabase
    .from('consignment_verifications')
    .select('evidence_path')
    .eq('id', verificationId)
    .eq('order_id', orderId)
    .maybeSingle()
  if (recordError) {
    console.error(`Verification evidence authorization failed (${recordError.code || 'unknown'}): ${recordError.message}`)
    return NextResponse.json({ error: 'Unable to authorize this evidence request.' }, { status: 500 })
  }
  if (!record) return NextResponse.json({ error: 'Verification evidence was not found or is not accessible.' }, { status: 404 })

  const { data, error } = await getSupabaseAdmin().storage
    .from(evidenceBucket)
    .createSignedUrl(record.evidence_path, 300)
  if (error || !data?.signedUrl) {
    console.error(`Verification evidence link failed (${error?.statusCode || 'unknown'}): ${error?.message || 'No signed URL returned'}`)
    return NextResponse.json({ error: 'Private verification evidence is unavailable.' }, { status: 503 })
  }
  return NextResponse.redirect(data.signedUrl, 302)
}
