import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { email, password } = body

    // Validate input
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return NextResponse.json(
        { error: 'Email and password are required' },
        { status: 400 }
      )
    }

    const supabase = await createClient()
    const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    })

    if (authError) {
      if (authError.code === 'invalid_credentials') {
        return NextResponse.json(
          { error: 'Invalid credentials' },
          { status: 401 }
        )
      }

      if (authError.status === 429) {
        return NextResponse.json(
          { error: 'Too many sign-in attempts. Please try again later.' },
          { status: 429 }
        )
      }

      console.error('Authentication service failed:', {
        code: authError.code,
        status: authError.status,
      })
      return NextResponse.json(
        { error: 'Unable to sign in right now' },
        { status: 503 }
      )
    }

    if (!authData.user) {
      return NextResponse.json(
        { error: 'Invalid credentials' },
        { status: 401 }
      )
    }

    // Get user role from database
    const { data: userData, error: userError } = await getSupabaseAdmin()
      .from('users')
      .select('role, is_verified')
      .eq('id', authData.user.id)
      .single()

    if (userError) {
      console.error('Login profile lookup failed:', { code: userError.code, message: userError.message })
      return NextResponse.json({ error: 'Unable to verify your account right now' }, { status: 503 })
    }
    if (!userData) {
      return NextResponse.json(
        { error: 'User profile not found' },
        { status: 404 }
      )
    }

    return NextResponse.json({
      message: 'Login successful',
      user: {
        id: authData.user.id,
        email: authData.user.email,
        role: userData.role,
        is_verified: userData.is_verified,
      },
      session: authData.session,
    })
  } catch (error: unknown) {
    console.error('Login error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Login failed' },
      { status: 500 }
    )
  }
}