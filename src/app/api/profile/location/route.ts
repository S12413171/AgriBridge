import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function profileError(message: string): { status: number; error: string } {
  if (message.includes('UNAUTHENTICATED')) return { status: 401, error: 'Please sign in to update your location.' }
  if (message.includes('PROFILE_ROLE_REQUIRED')) return { status: 403, error: 'A farmer or buyer profile is required.' }
  if (message.includes('PROFILE_NOT_FOUND')) return { status: 404, error: 'Your profile could not be found.' }
  if (message.includes('COORDINATE_PAIR_REQUIRED')) return { status: 400, error: 'Enter both latitude and longitude, or leave both blank.' }
  if (message.includes('INVALID_COORDINATES')) return { status: 400, error: 'Coordinates are outside valid latitude or longitude ranges.' }
  return { status: 500, error: 'Unable to save profile location right now.' }
}

export async function GET() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'farmer' && identity.role !== 'buyer') {
    return NextResponse.json({ error: 'A farmer or buyer profile is required.' }, { status: 403 })
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('current_profile_location')
  if (error) {
    const mapped = profileError(error.message || '')
    if (mapped.status === 500) console.error('Profile location lookup failed:', { code: error.code, message: error.message })
    return NextResponse.json({ error: mapped.error }, { status: mapped.status })
  }
  return NextResponse.json(data)
}

export async function PUT(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'farmer' && identity.role !== 'buyer') {
    return NextResponse.json({ error: 'A farmer or buyer profile is required.' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid profile location request body.' }, { status: 400 })
  }
  if (!isRecord(body)) return NextResponse.json({ error: 'Invalid profile location request body.' }, { status: 400 })

  for (const field of ['address', 'district', 'state', 'pincode']) {
    const value = body[field]
    if (value !== undefined && value !== null
      && (typeof value !== 'string' || value.length > (field === 'address' ? 1000 : 100))) {
      return NextResponse.json({ error: `${field} must be valid text.` }, { status: 400 })
    }
  }
  for (const field of ['latitude', 'longitude']) {
    const value = body[field]
    if (value !== undefined && value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
      return NextResponse.json({ error: `${field} must be a finite number or null.` }, { status: 400 })
    }
  }

  const latitude = body.latitude === undefined ? null : body.latitude
  const longitude = body.longitude === undefined ? null : body.longitude
  if ((latitude === null) !== (longitude === null)) {
    return NextResponse.json({ error: 'Enter both latitude and longitude, or leave both blank.' }, { status: 400 })
  }
  if (typeof latitude === 'number' && (latitude < -90 || latitude > 90)) {
    return NextResponse.json({ error: 'Latitude must be between -90 and 90.' }, { status: 400 })
  }
  if (typeof longitude === 'number' && (longitude < -180 || longitude > 180)) {
    return NextResponse.json({ error: 'Longitude must be between -180 and 180.' }, { status: 400 })
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('update_current_profile_location', {
    p_latitude: latitude,
    p_longitude: longitude,
    p_address: body.address ?? null,
    p_district: body.district ?? null,
    p_state: body.state ?? null,
    p_pincode: body.pincode ?? null,
  })
  if (error) {
    const mapped = profileError(error.message || '')
    if (mapped.status === 500) console.error('Profile location update failed:', { code: error.code, message: error.message })
    return NextResponse.json({ error: mapped.error }, { status: mapped.status })
  }
  return NextResponse.json(data)
}
