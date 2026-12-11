import { NextRequest, NextResponse } from 'next/server'
import { MatchingEngine } from '@/services/matching'
import { MatchingCriteria } from '@/services/matching/scoring'
import { createClient } from '@/lib/supabase/server'
import { mapDetectedVegetableToCrop, normalizeCropName } from '@/lib/crops'
import { z } from 'zod'

function isValidIsoDate(value: string) {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

const criteriaSchema = z.object({
  product_name: z.string().trim().min(1).max(100),
  unit: z.enum(['kg', 'quintal', 'tonne', 'pieces', 'dozen']),
  required_quantity: z.number().int().positive().max(10_000_000),
  variety: z.string().trim().min(1).max(100).optional(),
  max_price: z.number().positive().max(1_000_000).optional(),
  buyer_location: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }).strict().optional(),
  availability_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isValidIsoDate).optional(),
  quality_preference: z.enum(['A', 'B', 'C', 'any']).optional(),
  max_distance: z.number().min(0).max(20_000).optional(),
  strategy: z.enum(['balanced', 'lowest_cost', 'nearest', 'fewest_suppliers']).optional(),
}).strict().refine(
  (criteria) => criteria.max_distance === undefined || criteria.buyer_location !== undefined,
  { message: 'Provide buyer coordinates to filter by distance.' },
)

export async function POST(request: NextRequest) {
  try {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'A valid JSON matching request is required.' }, { status: 400 })
    }
    const parsedCriteria = criteriaSchema.safeParse(body)
    if (!parsedCriteria.success) {
      const issue = parsedCriteria.error.issues[0]
      const field = issue?.path?.[0]
      const fieldErrors: Record<string, string> = {
        product_name: 'Select an available crop.',
        unit: 'Select a compatible unit.',
        required_quantity: 'Enter a positive whole quantity.',
        variety: 'Select a compatible variety.',
        buyer_location: 'Enter a valid delivery location.',
        max_distance: 'Enter a valid distance or remove the distance filter.',
      }
      const message = typeof field === 'string'
        ? fieldErrors[field] ?? 'Matching criteria are incomplete or invalid.'
        : 'Matching criteria are incomplete or invalid.'
      return NextResponse.json(
        { error: message },
        { status: 400 },
      )
    }
    let productName: string
    try {
      productName = mapDetectedVegetableToCrop(parsedCriteria.data.product_name)
        ?? normalizeCropName(parsedCriteria.data.product_name)
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Product name is invalid.' },
        { status: 400 },
      )
    }
    const criteria: MatchingCriteria = { ...parsedCriteria.data, product_name: productName }

    try {
      const supabase = await createClient()
      const { data: authData, error: authError } = await supabase.auth.getUser()
      if (authError || !authData.user) {
        return NextResponse.json(
          { error: 'Sign in with a verified buyer account to use supplier matching.' },
          { status: 401 }
        )
      }

      const { data: profile, error: profileError } = await supabase
        .from('users')
        .select('role,is_verified')
        .eq('id', authData.user.id)
        .maybeSingle()
      if (profileError) {
        console.error('Supplier matching profile lookup failed:', {
          code: profileError.code,
          message: profileError.message,
        })
        return NextResponse.json({ error: 'Unable to verify buyer access.' }, { status: 503 })
      }
      if (profile?.role !== 'buyer' || profile.is_verified !== true) {
        return NextResponse.json(
          { error: 'A verified buyer account is required to view supplier matching.' },
          { status: 403 }
        )
      }

      const result = await MatchingEngine.findSuppliers(criteria, supabase)
      return NextResponse.json(result)
    } catch (dbError) {
      console.error('Supplier search database request failed:', dbError)
      return NextResponse.json(
        { error: 'Supplier search is temporarily unavailable.' },
        { status: 503 }
      )
    }
  } catch (error: unknown) {
    console.error('Matching error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to find matching suppliers' },
      { status: 500 }
    )
  }
}