import { NextResponse } from 'next/server'

export async function DELETE() {
  return NextResponse.json({
    error: 'Facial credentials cannot be removed through account settings.',
  }, { status: 403 })
}
