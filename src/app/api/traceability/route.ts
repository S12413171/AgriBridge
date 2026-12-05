import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { createClient } from '@/lib/supabase/server'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }

  const orderId = request.nextUrl.searchParams.get('order_id')
  const productId = request.nextUrl.searchParams.get('product_id')
  const rawLimit = request.nextUrl.searchParams.get('limit')
  const limit = rawLimit === null ? 100 : Number(rawLimit)
  const beforeCreatedAt = request.nextUrl.searchParams.get('before_created_at')
  const beforeId = request.nextUrl.searchParams.get('before_id')
  if ((orderId === null) === (productId === null)
    || (orderId !== null && !uuidPattern.test(orderId))
    || (productId !== null && !uuidPattern.test(productId))
    || !Number.isSafeInteger(limit)
    || limit < 1
    || limit > 200
    || ((beforeCreatedAt === null) !== (beforeId === null))
    || (beforeCreatedAt !== null
      && (beforeCreatedAt.length > 64 || !Number.isFinite(Date.parse(beforeCreatedAt))))
    || (beforeId !== null && !uuidPattern.test(beforeId))) {
    return NextResponse.json(
      { error: 'Provide exactly one valid order_id or product_id.' },
      { status: 400 },
    )
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_authorized_traceability_events', {
    p_order_id: orderId,
    p_product_id: productId,
    p_limit: limit + 1,
    p_before_created_at: beforeCreatedAt,
    p_before_id: beforeId,
  })
  if (error) {
    if (error.message.includes('TRACEABILITY_ACCESS_FORBIDDEN')) {
      return NextResponse.json({ error: 'You are not authorized to view these traceability records.' }, { status: 403 })
    }
    if (error.message.includes('UNAUTHENTICATED')) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    console.error('Traceability metadata lookup failed:', { code: error.code })
    return NextResponse.json({ error: 'Unable to load traceability records.' }, { status: 500 })
  }
  const rows = data ?? []
  const hasMore = rows.length > limit
  const events = hasMore ? rows.slice(0, limit) : rows
  const lastEvent = events.at(-1)
  return NextResponse.json(
    {
      events,
      next_cursor: hasMore && lastEvent
        ? { created_at: lastEvent.created_at, id: lastEvent.id }
        : null,
    },
    {
      headers: {
        'Cache-Control': 'private, no-store, max-age=0',
        'Pragma': 'no-cache',
      },
    },
  )
}
