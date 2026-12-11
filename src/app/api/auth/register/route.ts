import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'

const baseSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(6).max(128),
  phone: z.string().trim().max(20).nullable().optional(),
}).strict()

const registrationSchema = z.discriminatedUnion('role', [
  baseSchema.extend({ role: z.literal('farmer') }),
  baseSchema.extend({ role: z.literal('buyer') }),
])

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid registration request.' }, { status: 400 })
  }

  const parsed = registrationSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({
      error: parsed.error.issues[0]?.message ?? 'Provide valid registration details.',
    }, { status: 400 })
  }

  try {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.signUp({
      email: parsed.data.email.toLowerCase(),
      password: parsed.data.password,
      options: {
        data: {
          role: parsed.data.role,
          phone: parsed.data.phone || null,
        },
      },
    })

    if (error || !data.user) {
      if (error?.code === 'user_already_exists' || error?.code === 'email_exists') {
        return NextResponse.json({
          message: 'If registration is available for this address, check your email. Existing accounts can sign in.',
        }, { status: 201 })
      }
      console.error('Registration failed:', { code: error?.code, message: error?.message })
      return NextResponse.json({ error: 'Unable to create the account. Please try again later.' }, { status: 503 })
    }

    return NextResponse.json({
      message: 'If registration is available for this address, check your email. Existing accounts can sign in.',
    }, { status: 201 })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : ''
    console.error('Registration service unavailable:', error)
    if (message.startsWith('Supabase server configuration is incomplete')) {
      return NextResponse.json({ error: 'Account registration is temporarily unavailable.' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Unable to create the account. Please try again later.' }, { status: 503 })
  }
}
