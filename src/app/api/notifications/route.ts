import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { getSupabaseAdmin } from '@/lib/supabase/admin'

export async function GET() {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', identity.userId)
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: 'Failed to fetch notifications' }, { status: 500 })
  return NextResponse.json(data)
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (identity.role !== 'admin') return NextResponse.json({ error: 'Admin role required' }, { status: 403 })

  const body = await request.json()
  if (!body.user_id || !body.type || !body.title || !body.message) {
    return NextResponse.json({ error: 'user_id, type, title and message are required' }, { status: 400 })
  }

  const { data, error } = await getSupabaseAdmin()
    .from('notifications')
    .insert({
      user_id: body.user_id,
      type: body.type,
      title: body.title,
      message: body.message,
      related_order_id: body.related_order_id || null,
      is_read: false,
    })
    .select()
    .single()
  if (error) return NextResponse.json({ error: 'Failed to create notification' }, { status: 500 })
  return NextResponse.json(data)
}

export async function PATCH(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })

  const body = await request.json()
  if (!body.notification_id || body.action !== 'mark_read') {
    return NextResponse.json({ error: 'notification_id and mark_read action are required' }, { status: 400 })
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('id', body.notification_id)
    .eq('user_id', identity.userId)
  if (error) return NextResponse.json({ error: 'Failed to update notification' }, { status: 500 })
  return NextResponse.json({ success: true })
}
