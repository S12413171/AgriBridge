import type { RouteSupplier } from '@/lib/logistics/route'

export interface VerificationLocationSnapshot {
  decision?: unknown
  farmer_id?: unknown
  location_type?: unknown
  location_lat?: unknown
  location_lng?: unknown
  verification_point_id?: unknown
}

export interface CurrentVerificationPoint {
  id: string
  location_lat: number | string | null
  location_lng: number | string | null
}

export type StaleVerificationLocation = 'farmer_pickup' | 'registered_point' | 'unknown'

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function sameCoordinates(
  latA: unknown,
  lngA: unknown,
  latB: unknown,
  lngB: unknown,
): boolean {
  const parsed = [latA, lngA, latB, lngB].map(numberOrNull)
  return parsed.every((value) => value !== null)
    && parsed[0] === parsed[2]
    && parsed[1] === parsed[3]
}

export function findStaleApprovedVerificationLocation(
  verifications: VerificationLocationSnapshot[],
  suppliers: RouteSupplier[],
  verificationPoints: CurrentVerificationPoint[],
): StaleVerificationLocation | null {
  for (const verification of verifications) {
    if (verification.decision !== 'approved') continue

    if (verification.location_type === 'farmer_pickup') {
      const supplier = suppliers.find((candidate) => candidate.farmer_id === verification.farmer_id)
      if (!supplier || !sameCoordinates(
        verification.location_lat,
        verification.location_lng,
        supplier.lat,
        supplier.lng,
      )) return 'farmer_pickup'
      continue
    }

    if (verification.location_type === 'registered_point') {
      const point = verificationPoints.find((candidate) => candidate.id === verification.verification_point_id)
      if (!point || !sameCoordinates(
        verification.location_lat,
        verification.location_lng,
        point.location_lat,
        point.location_lng,
      )) return 'registered_point'
      continue
    }

    return 'unknown'
  }
  return null
}
