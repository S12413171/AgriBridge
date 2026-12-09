import { NextResponse } from 'next/server'

export const HISTORICAL_RESEARCH_RESTRICTED_ERROR = 'historical_research_restricted'

export function isPublicHistoricalResearchEnabled() {
  return process.env.HISTORICAL_RESEARCH_PUBLIC_ACCESS === 'true'
}

export function isLocalHistoricalResearchDemoEnabled() {
  return process.env.NODE_ENV === 'development'
    && process.env.HISTORICAL_RESEARCH_LOCAL_DEMO === 'true'
}

export function isHistoricalResearchAccessEnabled() {
  return isPublicHistoricalResearchEnabled() || isLocalHistoricalResearchDemoEnabled()
}

export function historicalResearchRestrictedResponse() {
  return NextResponse.json(
    { error: HISTORICAL_RESEARCH_RESTRICTED_ERROR },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  )
}
