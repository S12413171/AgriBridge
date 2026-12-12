import { NextRequest, NextResponse } from 'next/server'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'
import { createClient } from '@/lib/supabase/server'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assignmentError(message: string, code: string): { status: number; error: string } {
  if (code === 'PGRST202' || code === '42P01' || code === 'PGRST205') {
    return { status: 503, error: 'Verification point assignments are not deployed. Apply migration 031.' }
  }
  if (message.includes('UNAUTHENTICATED') || message.includes('FACE_AUTH_REQUIRED')) {
    return { status: 401, error: 'Administrator facial authorization is required.' }
  }
  if (message.includes('VERIFICATION_ROLE_REQUIRED')) {
    return { status: 403, error: 'Only an authorized administrator can assign verification points.' }
  }
  if (message.includes('VERIFICATION_POINT_NOT_AUTHORIZED')) {
    return { status: 403, error: 'Select an active verification point assigned to your account.' }
  }
  if (message.includes('ORDER_NOT_FOUND')) return { status: 404, error: 'The order was not found or is inaccessible.' }
  if (message.includes('VERIFICATION_ASSIGNMENT_ORDER_LOCKED')) {
    return { status: 409, error: 'Points can only be assigned before verification and dispatch on ready orders.' }
  }
  if (message.includes('VERIFICATION_ASSIGNMENT_ALREADY_VERIFIED')) {
    return { status: 409, error: 'A supplier allocation has already been verified and can no longer be reassigned.' }
  }
  if (message.includes('VERIFICATION_ASSIGNMENT_ALLOCATION_INVALID')) {
    return { status: 409, error: 'A supplier allocation is not eligible for verification-point assignment.' }
  }
  if (message.includes('VERIFICATION_ASSIGNMENT_INPUT_INVALID')) {
    return { status: 400, error: 'Provide unique supplier allocations and valid verification points.' }
  }
  return { status: 500, error: 'Unable to save verification point assignments.' }
}

export async function POST(request: NextRequest) {
  const authorization = await getAdminFaceAuthorization()
  if (!authorization.identity) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid assignment request.' }, { status: 400 })
  }
  if (!isRecord(body) || typeof body.order_id !== 'string' || !uuidPattern.test(body.order_id)
    || !Array.isArray(body.assignments) || body.assignments.length === 0
    || body.assignments.length > 100
    || body.assignments.some((entry) => !isRecord(entry)
      || typeof entry.farmer_id !== 'string' || !uuidPattern.test(entry.farmer_id)
      || typeof entry.verification_point_id !== 'string' || !uuidPattern.test(entry.verification_point_id))) {
    return NextResponse.json({ error: 'Provide an order and valid supplier-to-point assignments.' }, { status: 400 })
  }

  const farmerIds = body.assignments.map((entry) => (entry as Record<string, string>).farmer_id)
  if (new Set(farmerIds).size !== farmerIds.length) {
    return NextResponse.json({ error: 'Each supplier can only be assigned once per request.' }, { status: 400 })
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('assign_marketplace_verification_points', {
    p_order_id: body.order_id,
    p_assignments: body.assignments,
  })
  if (error) {
    const mapped = assignmentError(error.message || '', error.code || '')
    if (mapped.status === 500) {
      console.error(`Verification point assignment failed (${error.code || 'unknown'}): ${error.message}`)
    }
    return NextResponse.json({ error: mapped.error }, { status: mapped.status })
  }
  return NextResponse.json(data)
}
