import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function GET() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only administrators can manage verification points.' }, { status: 403 })
  }
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('verification_points')
    .select('id,name,address,location_lat,location_lng,is_active,authorized_verifier_id,max_device_distance_km,created_at,updated_at')
    .order('name')
  if (error) {
    console.error(`Verification point listing failed (${error.code || 'unknown'}): ${error.message}`)
    return NextResponse.json({ error: 'Unable to load verification points. Confirm migration 015 is applied.' }, { status: 503 })
  }
  return NextResponse.json(data)
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') {
    return NextResponse.json({ error: 'Only administrators can manage verification points.' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid verification point request.' }, { status: 400 })
  }
  if (!isRecord(body)) return NextResponse.json({ error: 'Invalid verification point request.' }, { status: 400 })
  const supabase = await createClient()

  if (body.action === 'deactivate' || body.action === 'activate') {
    if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) {
      return NextResponse.json({ error: 'A valid verification point id is required.' }, { status: 400 })
    }
    const { error } = await supabase
      .from('verification_points')
      .update({ is_active: body.action === 'activate', updated_at: new Date().toISOString() })
      .eq('id', body.id)
    if (error) {
      console.error(`Verification point status update failed (${error.code || 'unknown'}): ${error.message}`)
      return NextResponse.json({ error: 'Unable to update the verification point.' }, { status: 500 })
    }
    return NextResponse.json({ id: body.id, is_active: body.action === 'activate' })
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const address = typeof body.address === 'string' ? body.address.trim() : ''
  const lat = typeof body.location_lat === 'number' ? body.location_lat : Number.NaN
  const lng = typeof body.location_lng === 'number' ? body.location_lng : Number.NaN
  const verifierId = typeof body.authorized_verifier_id === 'string'
    ? body.authorized_verifier_id
    : identity.userId
  const maxDeviceDistanceKm = typeof body.max_device_distance_km === 'number'
    ? body.max_device_distance_km
    : 1
  if (!name || name.length > 150 || !address || address.length > 500
    || !Number.isFinite(lat) || lat < -90 || lat > 90
    || !Number.isFinite(lng) || lng < -180 || lng > 180
    || !uuidPattern.test(verifierId)
    || !Number.isFinite(maxDeviceDistanceKm) || maxDeviceDistanceKm <= 0 || maxDeviceDistanceKm > 100
    || (body.id !== undefined && (typeof body.id !== 'string' || !uuidPattern.test(body.id)))) {
    return NextResponse.json({ error: 'Provide a name, address, valid coordinates, and authorized administrator.' }, { status: 400 })
  }
  const { data: verifier, error: verifierError } = await getSupabaseAdmin()
    .from('users')
    .select('role')
    .eq('id', verifierId)
    .maybeSingle()
  if (verifierError || verifier?.role !== 'admin') {
    return NextResponse.json({ error: 'The assigned verifier must be an administrator.' }, { status: 400 })
  }

  const values = {
    name,
    address,
    location_lat: lat,
    location_lng: lng,
    authorized_verifier_id: verifierId,
    max_device_distance_km: maxDeviceDistanceKm,
    updated_at: new Date().toISOString(),
  }
  const result = typeof body.id === 'string'
    ? await supabase.from('verification_points').update(values).eq('id', body.id).select().single()
    : await supabase.from('verification_points').insert(values).select().single()
  if (result.error) {
    console.error(`Verification point save failed (${result.error.code || 'unknown'}): ${result.error.message}`)
    return NextResponse.json({ error: 'Unable to save the verification point.' }, { status: 500 })
  }
  return NextResponse.json(result.data, { status: typeof body.id === 'string' ? 200 : 201 })
}
