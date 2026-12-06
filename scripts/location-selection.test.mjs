import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { importTypeScriptModule } from './test-utils/import-typescript.mjs'

const { normalizeNominatimRecord } = await importTypeScriptModule('src/lib/geocoding/nominatim.ts')

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const read = (path) => readFileSync(resolve(root, path), 'utf8')
const geocodeRoute = read('src/app/api/location/geocode/route.ts')
const locationPicker = read('src/components/logistics/location-picker.tsx')
const farmerProfile = read('src/app/farmer/profile/page.tsx')
const buyerProfile = read('src/app/buyer/profile/page.tsx')
const farmerApi = read('src/app/api/profile/farmer/route.ts')
const buyerApi = read('src/app/api/profile/buyer/route.ts')
const logisticsServer = read('src/lib/logistics/server.ts')

test('normalizes Indian village, district, state and postcode fields without inventing missing values', () => {
  const location = normalizeNominatimRecord({
    display_name: 'Main Road, Maindargi, Akkalkot, Solapur, Maharashtra, India',
    lat: '19.9975',
    lon: '73.7898',
    address: {
      road: 'Main Road',
      village: 'Maindargi',
      county: 'Akkalkot',
      state_district: 'Solapur',
      state: 'Maharashtra',
      postcode: '413305',
      country: 'India',
    },
  })

  assert.deepEqual(location, {
    display_name: 'Main Road, Maindargi, Akkalkot, Solapur, Maharashtra, India',
    lat: 19.9975,
    lng: 73.7898,
    address: 'Main Road, Maindargi, Akkalkot',
    locality: '',
    village: 'Maindargi',
    city: '',
    subdistrict: 'Akkalkot',
    district: 'Solapur',
    state: 'Maharashtra',
    pincode: '413305',
  })

  const incomplete = normalizeNominatimRecord({
    display_name: 'Unnamed locality, India',
    lat: 20,
    lon: 78,
    address: { village: 'Unnamed locality', state: 'Maharashtra' },
  })
  assert.equal(incomplete?.address, 'Unnamed locality')
  assert.equal(incomplete?.locality, '')
  assert.equal(incomplete?.district, '')
  assert.equal(incomplete?.pincode, '')
})

test('rejects invalid coordinates and malformed geocoder records', () => {
  assert.equal(normalizeNominatimRecord({ display_name: 'Invalid', lat: 91, lon: 0 }), null)
  assert.equal(normalizeNominatimRecord({ display_name: 'Invalid', lat: 0, lon: -181 }), null)
  assert.equal(normalizeNominatimRecord({ lat: 0, lon: 0 }), null)
})

test('geocoding is authenticated, explicit-submit only, rate limited, cached and identified', () => {
  assert.match(geocodeRoute, /getAuthenticatedIdentity\(\)/)
  assert.match(geocodeRoute, /userRequestLimit\s*=\s*20/)
  assert.match(geocodeRoute, /cacheTtlMs/)
  assert.match(geocodeRoute, /User-Agent/)
  assert.match(geocodeRoute, /1100\s*-\s*\(Date\.now\(\)\s*-\s*lastUpstreamRequestAt\)/)
  assert.match(geocodeRoute, /query\.length < 3/)
  assert.match(geocodeRoute, /countrycodes', 'in'/)
  assert.doesNotMatch(locationPicker, /nominatim\.openstreetmap\.org/)
  assert.match(locationPicker, /onKeyDown/)
  assert.match(locationPicker, /onClick=\{\(\) => void searchAddress\(\)\}/)
})

test('both profile editors require explicit confirmation and save complete coordinate pairs through owner-scoped APIs', () => {
  for (const profile of [farmerProfile, buyerProfile]) {
    assert.match(profile, /onConfirmLocation=\{confirmLocation\}/)
    assert.match(profile, /locationNeedsConfirmation/)
    assert.match(profile, /handleManualCoordinateChange/)
    assert.match(profile, /setLocationNeedsConfirmation\(true\)/)
  }
  for (const api of [farmerApi, buyerApi]) {
    assert.match(api, /getAuthenticatedIdentity\(\)/)
    assert.match(api, /\.role !== '(?:farmer|buyer)'/)
    assert.match(api, /location_lat: z\.number\(\)\.min\(-90\)\.max\(90\)\.nullable\(\)/)
    assert.match(api, /location_lng: z\.number\(\)\.min\(-180\)\.max\(180\)\.nullable\(\)/)
    assert.match(api, /p_location_lat: profile\.location_lat/)
    assert.match(api, /p_location_lng: profile\.location_lng/)
  }
})

test('new route preparation reads saved supplier and buyer coordinates and historical stops remain snapshots', () => {
  assert.match(logisticsServer, /location_lat,location_lng/)
  assert.match(logisticsServer, /parseRouteCoordinates\(\{ lat: point\.location_lat, lng: point\.location_lng \}\)/)
  const dispatchMigration = read('supabase/migrations/014_dispatch_route_snapshots.sql')
  assert.match(dispatchMigration, /dispatch_snapshot/)
  assert.match(dispatchMigration, /location_lat/)
  assert.match(dispatchMigration, /location_lng/)
})
