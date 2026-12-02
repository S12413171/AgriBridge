import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'

const profileSchema = z.object({
  name: z.string().trim().min(1).max(255),
  type: z.enum(['individual', 'fpo']),
  fpo_name: z.string().max(255).nullable().optional(),
  address: z.string().max(2000).nullable().optional(),
  district: z.string().max(100).nullable().optional(),
  state: z.string().max(100).nullable().optional(),
  pincode: z.string().max(10).nullable().optional(),
  location_lat: z.number().min(-90).max(90).nullable(),
  location_lng: z.number().min(-180).max(180).nullable(),
}).strict().refine(
  (profile) => (profile.location_lat === null) === (profile.location_lng === null),
  { message: 'Enter both latitude and longitude, or leave both blank.' },
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function profileError(message: string, code: string) {
  if (message.includes('UNAUTHENTICATED')) return { status: 401, error: 'Authentication required.' }
  if (message.includes('FARMER_PROFILE_NOT_FOUND')) return { status: 404, error: 'Farmer profile not found.' }
  if (message.includes('FARMER_PROFILE_INPUT_INVALID')) return { status: 400, error: 'Farmer profile details are invalid.' }
  console.error('Farmer profile operation failed:', { code, message })
  return { status: 500, error: 'Unable to load or save your farmer profile.' }
}

export async function GET() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
  if (identity.role !== 'farmer') return NextResponse.json({ error: 'Farmer role required.' }, { status: 403 })

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_current_farmer_profile')
  if (error) {
    const mapped = profileError(error.message || '', error.code || '')
    return NextResponse.json({ error: mapped.error }, { status: mapped.status })
  }
  if (!isRecord(data)) return NextResponse.json({ error: 'Farmer profile response was invalid.' }, { status: 500 })
  return NextResponse.json({ ...data, email: identity.email })
}

export async function PUT(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
  if (identity.role !== 'farmer') return NextResponse.json({ error: 'Farmer role required.' }, { status: 403 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid farmer profile request.' }, { status: 400 })
  }
  const parsed = profileSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid farmer profile details.' }, { status: 400 })
  }

  const profile = parsed.data
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('update_current_farmer_profile', {
    p_name: profile.name,
    p_type: profile.type,
    p_fpo_name: profile.fpo_name ?? null,
    p_address: profile.address ?? null,
    p_district: profile.district ?? null,
    p_state: profile.state ?? null,
    p_pincode: profile.pincode ?? null,
    p_location_lat: profile.location_lat,
    p_location_lng: profile.location_lng,
  })
  if (error) {
    const mapped = profileError(error.message || '', error.code || '')
    return NextResponse.json({ error: mapped.error }, { status: mapped.status })
  }
  if (!isRecord(data)) return NextResponse.json({ error: 'Farmer profile response was invalid.' }, { status: 500 })
  return NextResponse.json({ ...data, email: identity.email })
}
