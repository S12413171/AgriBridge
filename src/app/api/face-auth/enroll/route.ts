import { NextResponse } from 'next/server'

export async function POST() {
  return NextResponse.json(
    { error: 'Public facial enrollment is disabled.' },
    { status: 404 },
  )
}
