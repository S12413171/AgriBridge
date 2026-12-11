import { NextResponse } from 'next/server'
import { setupSIHDemo } from '@/lib/demo/sih-demo'
import { areDemoToolsEnabled } from '@/lib/demo/config'
import { getAdminFaceAuthorization } from '@/lib/face-auth/server'

export async function POST() {
  try {
    if (!areDemoToolsEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const authorization = await getAdminFaceAuthorization()
    if (!authorization.identity) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }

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