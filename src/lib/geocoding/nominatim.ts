import type { RouteCoordinates } from '@/lib/logistics/route'

export interface GeocodedLocation extends RouteCoordinates {
  display_name: string
  address: string
  locality: string
  village: string
  city: string
  subdistrict: string
  district: string
  state: string
  pincode: string
}

interface NominatimAddress {
  [key: string]: unknown
}

interface NominatimRecord {
  display_name?: unknown
  lat?: unknown
  lon?: unknown
  address?: unknown
}

function firstAddressValue(address: NominatimAddress, keys: string[]): string {
  for (const key of keys) {
    const value = address[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

export function normalizeNominatimRecord(value: unknown): GeocodedLocation | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as NominatimRecord
  const lat = typeof record.lat === 'string' || typeof record.lat === 'number'
    ? Number(record.lat)
    : Number.NaN
  const lng = typeof record.lon === 'string' || typeof record.lon === 'number'
    ? Number(record.lon)
    : Number.NaN
  if (!Number.isFinite(lat) || lat < -90 || lat > 90
    || !Number.isFinite(lng) || lng < -180 || lng > 180) return null

  const sourceAddress = typeof record.address === 'object'
    && record.address !== null
    && !Array.isArray(record.address)
    ? record.address as NominatimAddress
    : {}
  const houseNumber = firstAddressValue(sourceAddress, ['house_number'])
  const street = firstAddressValue(sourceAddress, ['road', 'pedestrian', 'residential', 'footway'])
  const streetAddress = [houseNumber, street].filter(Boolean).join(' ')
  const locality = firstAddressValue(sourceAddress, [
    'neighbourhood',
    'suburb',
    'quarter',
    'locality',
    'residential',
  ])
  const village = firstAddressValue(sourceAddress, ['village', 'hamlet'])
  const city = firstAddressValue(sourceAddress, [
    'town',
    'city',
  ])
  const subdistrict = firstAddressValue(sourceAddress, [
    'subdistrict',
    'taluka',
    'taluk',
    'tehsil',
    // Nominatim commonly returns an Indian taluka in `county`.
    'county',
  ])
  const displayName = typeof record.display_name === 'string' ? record.display_name.trim() : ''
  if (!displayName) return null

  return {
    display_name: displayName,
    lat,
    lng,
    address: [...new Set([streetAddress, locality, village, city, subdistrict].filter(Boolean))].join(', '),
    locality,
    village,
    city,
    subdistrict,
    // In Indian responses `county` may be a taluka (for example Akkalkot).
    // Only use explicit district-level tags so a subdistrict is never saved as district.
    district: firstAddressValue(sourceAddress, ['state_district', 'district']),
    state: firstAddressValue(sourceAddress, ['state']),
    pincode: firstAddressValue(sourceAddress, ['postcode']),
  }
}

export function isGeocodedLocation(value: unknown): value is GeocodedLocation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Partial<GeocodedLocation>
  return typeof candidate.display_name === 'string'
    && typeof candidate.address === 'string'
    && typeof candidate.locality === 'string'
    && typeof candidate.village === 'string'
    && typeof candidate.city === 'string'
    && typeof candidate.subdistrict === 'string'
    && typeof candidate.district === 'string'
    && typeof candidate.state === 'string'
    && typeof candidate.pincode === 'string'
    && typeof candidate.lat === 'number'
    && Number.isFinite(candidate.lat)
    && candidate.lat >= -90
    && candidate.lat <= 90
    && typeof candidate.lng === 'number'
    && Number.isFinite(candidate.lng)
    && candidate.lng >= -180
    && candidate.lng <= 180
}
