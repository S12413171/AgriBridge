import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { email, password, role, phone } = body

    // Validate input
    if (!email || !password || !role) {
      return NextResponse.json(
        { error: 'Email, password, and role are required' },
        { status: 400 }
      )
    }

    if (!['farmer', 'buyer'].includes(role)) {
      return NextResponse.json(
        { error: 'Invalid role' },
        { status: 400 }
      )
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { phone: phone || null },
    })

    if (authError || !authData.user) {
      return NextResponse.json(
        { error: authError?.message || 'Failed to create user' },
        { status: 500 }
      )
    }

    // Create user record in our users table
    const { error: userError } = await supabaseAdmin
      .from('users')
      .insert({
        id: authData.user.id,
        email: authData.user.email,
        phone: phone || null,
        password_hash: '', // Supabase Auth handles password hashing
        role: role as 'farmer' | 'buyer',
        is_verified: false,
      })

    if (userError) {
      // Rollback auth user if database insert fails
      await supabaseAdmin.auth.admin.deleteUser(authData.user.id)
      return NextResponse.json(
        { error: 'Failed to create user profile' },
        { status: 500 }
      )
    }

    if (role === 'farmer') {
      const { error: farmerError } = await supabaseAdmin
        .from('farmers')
        .insert({
          user_id: authData.user.id,
          name: email.split('@')[0],
          type: 'individual',
          verification_status: 'pending',
        })
      if (farmerError) {
        await supabaseAdmin.from('users').delete().eq('id', authData.user.id)
        await supabaseAdmin.auth.admin.deleteUser(authData.user.id)
        return NextResponse.json({ error: 'Failed to create farmer profile' }, { status: 500 })
      }
    } else {
      const { error: buyerError } = await supabaseAdmin
        .from('buyers')
        .insert({
          user_id: authData.user.id,
          name: email.split('@')[0],
          type: 'individual',
        })
      if (buyerError) {
        await supabaseAdmin.from('users').delete().eq('id', authData.user.id)
        await supabaseAdmin.auth.admin.deleteUser(authData.user.id)
        return NextResponse.json({ error: 'Failed to create buyer profile' }, { status: 500 })
      }
    }

    return NextResponse.json({
      message: 'User created successfully',
      user: {
        id: authData.user.id,
        email: authData.user.email,
        role,
      },
    })
  } catch (error: unknown) {
    console.error('Registration error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Registration failed' },
      { status: 500 }
    )
  }
}