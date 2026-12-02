import { NextResponse } from 'next/server'
import { setupSIHDemo } from '@/lib/demo/sih-demo'
import { areDemoToolsEnabled } from '@/lib/demo/config'
import { getAuthenticatedIdentity } from '@/lib/auth/server'

export async function POST() {
  try {
    if (!areDemoToolsEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const identity = await getAuthenticatedIdentity()
    if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    if (identity.role !== 'admin') return NextResponse.json({ error: 'Admin role required' }, { status: 403 })

    const result = setupSIHDemo()
    
    return NextResponse.json(result)
  } catch (error: unknown) {
    console.error('SIH demo setup error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to setup SIH demo scenario' },
      { status: 500 }
    )
  }
}