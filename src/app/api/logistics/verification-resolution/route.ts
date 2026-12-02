import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only administrators can resolve rejected consignments.' }, { status: 403 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid resolution request.' }, { status: 400 })
  }
  if (!isRecord(body) || typeof body.order_id !== 'string' || !uuidPattern.test(body.order_id)
    || typeof body.order_item_id !== 'string' || !uuidPattern.test(body.order_item_id)
    || (body.resolution !== 'replacement_requested' && body.resolution !== 'resolved')
    || typeof body.notes !== 'string' || !body.notes.trim()) {
    return NextResponse.json({ error: 'A rejected allocation, resolution and remarks are required.' }, { status: 400 })
  }
  const { data, error } = await getSupabaseAdmin().rpc('record_marketplace_consignment_resolution', {
    p_actor_id: identity.userId,
    p_order_id: body.order_id,
    p_order_item_id: body.order_item_id,
    p_resolution: body.resolution,
    p_notes: body.notes.trim().slice(0, 2000),
  })
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42P01') {
      return NextResponse.json({ error: 'Physical verification is not deployed. Apply migration 015.' }, { status: 503 })
    }
    if (error.message.includes('VERIFICATION_ROLE_REQUIRED')) {
      return NextResponse.json({ error: 'Only administrators can resolve rejected consignments.' }, { status: 403 })
    }
    if (error.message.includes('VERIFICATION_REJECTION_REQUIRED')) {
      return NextResponse.json({ error: 'This allocation has no rejected verification to resolve.' }, { status: 409 })
    }
    if (error.message.includes('VERIFICATION_RESOLUTION_DISPATCH_LOCKED')) {
      return NextResponse.json({ error: 'Resolution cannot be changed after dispatch or delivery.' }, { status: 409 })
    }
    console.error(`Consignment resolution write failed (${error.code || 'unknown'}): ${error.message}`)
    return NextResponse.json({ error: 'Unable to save the resolution event.' }, { status: 500 })
  }
  return NextResponse.json(data, { status: 201 })
}
