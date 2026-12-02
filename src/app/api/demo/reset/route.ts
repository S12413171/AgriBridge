import { NextResponse } from 'next/server'
import { resetAllDemoData, getDemoState } from '@/lib/demo/reset'
import { areDemoToolsEnabled } from '@/lib/demo/config'
import { getAuthenticatedIdentity } from '@/lib/auth/server'

export async function POST() {
  try {
    if (!areDemoToolsEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const identity = await getAuthenticatedIdentity()
    if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    if (identity.role !== 'admin') return NextResponse.json({ error: 'Admin role required' }, { status: 403 })

    const result = resetAllDemoData()
    
    return NextResponse.json({
      ...result,
      currentState: getDemoState(),
    })
  } catch (error: unknown) {
    console.error('Demo reset error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to reset demo data' },
      { status: 500 }
    )
  }
}

export async function GET() {
  try {
    if (!areDemoToolsEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const identity = await getAuthenticatedIdentity()
    if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    if (identity.role !== 'admin') return NextResponse.json({ error: 'Admin role required' }, { status: 403 })
    const state = getDemoState()
    return NextResponse.json(state)
  } catch (error: unknown) {
    console.error('Demo state error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to get demo state' },
      { status: 500 }
    )
  }
}