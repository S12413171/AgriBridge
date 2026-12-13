import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { faceAuthEnabled } from '@/lib/face-auth/config'
import {
  createFaceChallenge,
  getFaceTemplate,
  requireAuthenticatedSession,
} from '@/lib/face-auth/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

const schema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
})

export async function POST(request: NextRequest) {
  try {
    const body = schema.parse(await request.json())
    const supabase = await createClient()
    const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
      email: body.email,
      password: body.password,
    })

    if (authError) {
      if (authError.code === 'invalid_credentials') {
        return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
      }
      if (authError.status === 429) {
        return NextResponse.json(
          { error: 'Too many sign-in attempts. Please try again later.' },
          { status: 429 },
        )
      }
      console.error('Authentication service failed:', {
        code: authError.code,
        status: authError.status,
      })
      return NextResponse.json({ error: 'Unable to sign in right now' }, { status: 503 })
    }

    if (!authData.user || !authData.session) {
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
    }

    const { data: userData, error: userError } = await getSupabaseAdmin()
      .from('users')
      .select('role, is_verified')
      .eq('id', authData.user.id)
      .single()

    if (userError || !userData) {
      await supabase.auth.signOut()
      console.error('Login profile lookup failed:', {
        code: userError?.code,
        message: userError?.message,
      })
      return NextResponse.json({ error: 'Unable to verify your account right now' }, { status: 503 })
    }

    if (userData.role === 'admin') {
      if (!faceAuthEnabled()) {
        await supabase.auth.signOut()
        return NextResponse.json(
          { error: 'Mandatory facial authentication is not configured.' },
          { status: 503 },
        )
      }

      if (!userData.is_verified) {
        await supabase.auth.signOut()
        return NextResponse.json(
          { error: 'Administrator facial authentication is not configured. Private owner enrollment is required.' },
          { status: 503 },
        )
      }

      const template = await getFaceTemplate(authData.user.id)
      if (!template) {
        await supabase.auth.signOut()
        return NextResponse.json(
          { error: 'Administrator facial authentication is not configured. Private owner enrollment is required.' },
          { status: 503 },
        )
      }

      let faceLoginStage = 'session_validation'
      try {
        const { identity, fingerprint, sessionId } = await requireAuthenticatedSession()
        if (identity.userId !== authData.user.id || identity.role !== 'admin') {
          throw new Error('INVALID_ADMIN_SESSION')
        }
        faceLoginStage = 'challenge_creation'
        const challenge = await createFaceChallenge(identity.userId, fingerprint, 'verify', sessionId)
        return NextResponse.json({
          message: 'Credentials verified. Facial authentication is required.',
          faceRequired: true,
          challenge: {
            id: challenge.id,
            purpose: challenge.purpose,
            expiresAt: challenge.expiresAt,
          },
          user: {
            id: authData.user.id,
            email: authData.user.email,
            role: userData.role,
            is_verified: userData.is_verified,
          },
          session: authData.session,
        })
      } catch (error) {
        await supabase.auth.signOut()
        const message = error instanceof Error ? error.message : ''
        if (message === 'RATE_LIMITED') {
          return NextResponse.json(
            { error: 'Too many face verification attempts. Try again later.' },
            { status: 429 },
          )
        }
        console.error('Admin facial login setup failed:', {
          stage: faceLoginStage,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorCode: error && typeof error === 'object' && 'code' in error
            && typeof error.code === 'string'
            ? error.code
            : undefined,
        })
        return NextResponse.json(
          { error: 'Mandatory facial authentication is temporarily unavailable.' },
          { status: 503 },
        )
      }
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
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Email and password are required' }, { status: 400 })
    }
    console.error('Login error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Login failed' },
      { status: 500 },
    )
  }
}
