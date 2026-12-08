import { NextResponse } from 'next/server'

export const HISTORICAL_RESEARCH_RESTRICTED_ERROR = 'historical_research_restricted'

export function isPublicHistoricalResearchEnabled() {
  return process.env.HISTORICAL_RESEARCH_PUBLIC_ACCESS === 'true'
}

export function historicalResearchRestrictedResponse() {
  return NextResponse.json(
    { error: HISTORICAL_RESEARCH_RESTRICTED_ERROR },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  )
}
