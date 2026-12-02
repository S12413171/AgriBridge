import { NextRequest, NextResponse } from 'next/server'
import { MatchingEngine } from '@/services/matching'
import { MatchingCriteria } from '@/services/matching/scoring'
import { createClient } from '@/lib/supabase/server'

export async function POST(request: NextRequest) {
  try {
    const criteria: MatchingCriteria = await request.json()

    // Validate required fields
    if (
      typeof criteria.product_name !== 'string' ||
      !criteria.product_name.trim() ||
      typeof criteria.unit !== 'string' ||
      !criteria.unit.trim() ||
      !Number.isFinite(criteria.required_quantity)
    ) {
      return NextResponse.json(
        { error: 'Missing required fields: product_name, unit, required_quantity' },
        { status: 400 }
      )
    }

    if (criteria.buyer_location && (
      !Number.isFinite(criteria.buyer_location.lat) ||
      !Number.isFinite(criteria.buyer_location.lng) ||
      criteria.buyer_location.lat < -90 ||
      criteria.buyer_location.lat > 90 ||
      criteria.buyer_location.lng < -180 ||
      criteria.buyer_location.lng > 180
    )) {
      return NextResponse.json(
        { error: 'Invalid buyer_location: lat and lng are required' },
        { status: 400 }
      )
    }
    if (criteria.max_distance !== undefined && !criteria.buyer_location) {
      return NextResponse.json(
        { error: 'Provide buyer coordinates to filter by distance.' },
        { status: 400 }
      )
    }

    // Validate quantity
    if (!Number.isSafeInteger(criteria.required_quantity) || criteria.required_quantity <= 0) {
      return NextResponse.json(
        { error: 'required_quantity must be greater than 0' },
        { status: 400 }
      )
    }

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