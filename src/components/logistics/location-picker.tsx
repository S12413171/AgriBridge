'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { Circle, CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import type { RouteCoordinates, RouteStop } from '@/lib/logistics/route'
import { getMapTileConfiguration } from '@/lib/logistics/map-tiles'
import { isGeocodedLocation } from '@/lib/geocoding/nominatim'
import type { GeocodedLocation } from '@/lib/geocoding/nominatim'

export interface LocationPickerPoint {
  id: string
  name: string
  address: string
  location_lat: number
  location_lng: number
  is_active: boolean
}

interface LocationPickerProps {
  value: RouteCoordinates | null
  onChange: (coordinates: RouteCoordinates) => void
  points?: LocationPickerPoint[]
  onAddressSuggestion?: (address: string) => void
  onLocationSuggestion?: (location: GeocodedLocation) => void
  onAccuracyChange?: (accuracyMeters: number | null) => void
  onGeocodingChange?: (busy: boolean) => void
  onConfirmLocation?: () => void
  emptyCenter?: RouteCoordinates
  routeStops?: RouteStop[]
  routeGeometry?: RouteCoordinates[] | null
  selectionKind?: 'pickup' | 'verification'
}

async function requestGeocoding(url: URL): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof payload === 'object' && payload !== null
      && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : 'Address lookup is temporarily unavailable.'
    throw new Error(message)
  }
  return payload
}

function pointIcon(selected: boolean, selectionKind: 'pickup' | 'verification' = 'pickup') {
  const kind = selected ? selectionKind : 'verification'
  const label = kind === 'verification' ? 'V' : 'P'
  return L.divIcon({
    className: 'route-map-marker',
    html: `<span class="route-network-marker route-network-marker--${kind}${selected ? ' route-network-marker--selected' : ''}" aria-hidden="true"><span class="route-network-marker__dot"></span><span class="route-network-marker__label">${label}</span></span>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21],
  })
}

function routeIcon(stop: RouteStop) {
  const label = stop.type === 'verification' ? 'V' : stop.type === 'delivery' ? 'D' : String(stop.sequence)
  return L.divIcon({
    className: 'route-map-marker',
    html: `<span class="route-network-marker route-network-marker--${stop.type}" aria-hidden="true"><span class="route-network-marker__dot"></span><span class="route-network-marker__label">${label}</span></span>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21],
  })
}

function MapSelection({ onChange }: { onChange: (coordinates: RouteCoordinates) => void }) {
  useMapEvents({
    click(event) {
      onChange({ lat: event.latlng.lat, lng: event.latlng.lng })
    },
  })
  return null
}

function MapCenter({ center, selected }: { center: [number, number]; selected: boolean }) {
  const map = useMap()
  useEffect(() => {
    map.setView(center, selected ? Math.max(map.getZoom(), 12) : map.getZoom(), { animate: false })
  }, [center, map, selected])
  return null
}

function FitRoute({ locations }: { locations: RouteCoordinates[] }) {
  const map = useMap()
  useEffect(() => {
    if (locations.length === 0) return
    const bounds = L.latLngBounds(locations.map(({ lat, lng }) => [lat, lng] as L.LatLngTuple))
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 13 })
  }, [locations, map])
  return null
}

function DraggableSelection({
  value,
  onChange,
  selectionKind,
}: {
  value: RouteCoordinates
  onChange: (coordinates: RouteCoordinates) => void
  selectionKind: 'pickup' | 'verification'
}) {
  return (
    <Marker
      position={[value.lat, value.lng]}
      icon={pointIcon(true, selectionKind)}
      draggable
      eventHandlers={{
        dragend(event) {
          const position = event.target.getLatLng()
          onChange({ lat: position.lat, lng: position.lng })
        },
      }}
    >
      <Popup>Selected location. Drag the marker to refine it.</Popup>
    </Marker>
  )
}

export function LocationPicker({
  value,
  onChange,
  points = [],
  onAddressSuggestion,
  onLocationSuggestion,
  onAccuracyChange,
  onGeocodingChange,
  onConfirmLocation,
  emptyCenter,
  routeStops = [],
  routeGeometry = null,
  selectionKind = 'pickup',
}: LocationPickerProps) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<GeocodedLocation[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [suggestedAddress, setSuggestedAddress] = useState('')
  const [deviceLocation, setDeviceLocation] = useState<{
    coordinates: RouteCoordinates
    accuracyMeters: number | null
  } | null>(null)
  const tileConfiguration = getMapTileConfiguration()
  const routeLocations = useMemo(() => [
    ...routeStops.map((stop) => stop.location),
    ...(value ? [value] : []),
  ], [routeStops, value])
  const routePositions = routeGeometry && routeGeometry.length > 1
    ? routeGeometry.map(({ lat, lng }) => [lat, lng] as L.LatLngTuple)
    : routeStops.map((stop) => [stop.location.lat, stop.location.lng] as L.LatLngTuple)
  const center = useMemo<[number, number]>(() => value
    ? [value.lat, value.lng]
    : points.length > 0
      ? [points[0].location_lat, points[0].location_lng]
      : emptyCenter ? [emptyCenter.lat, emptyCenter.lng] : [20.5937, 78.9629],
  [emptyCenter, points, value])
  const geocodeKey = useRef(0)

  const lookupAddress = useCallback(async (coordinates: RouteCoordinates) => {
    const key = ++geocodeKey.current
    try {
      const url = new URL('/api/location/geocode', window.location.origin)
      url.searchParams.set('lat', String(coordinates.lat))
      url.searchParams.set('lon', String(coordinates.lng))
      const found = await requestGeocoding(url)
      if (key !== geocodeKey.current) return
      if (!isGeocodedLocation(found)) {
        setError('No address suggestion was found. The selected coordinates are still available.')
        return
      }
      setSuggestedAddress(found.display_name)
      setQuery(found.display_name)
      onAddressSuggestion?.(found.display_name)
      onLocationSuggestion?.(found)
    } catch (caught) {
      if (key === geocodeKey.current) {
        setError(caught instanceof Error ? caught.message : 'Address lookup failed.')
      }
    } finally {
      if (key === geocodeKey.current) {
        setBusy(false)
        onGeocodingChange?.(false)
      }
    }
  }, [onAddressSuggestion, onGeocodingChange, onLocationSuggestion])

  const handleMapSelection = useCallback((coordinates: RouteCoordinates) => {
    geocodeKey.current += 1
    setBusy(true)
    setError('')
    setSuggestedAddress('')
    setQuery('')
    setResults([])
    onAccuracyChange?.(null)
    onGeocodingChange?.(true)
    onChange(coordinates)
    void lookupAddress(coordinates)
  }, [lookupAddress, onAccuracyChange, onChange, onGeocodingChange])

  const chooseResult = useCallback((result: GeocodedLocation) => {
    onChange({ lat: result.lat, lng: result.lng })
    onAccuracyChange?.(null)
    setSuggestedAddress(result.display_name)
    setQuery(result.display_name)
    setResults([])
    onAddressSuggestion?.(result.display_name)
    onLocationSuggestion?.(result)
    setError('')
  }, [onAddressSuggestion, onAccuracyChange, onChange, onLocationSuggestion])

  useEffect(() => {
    if (!value) geocodeKey.current += 1
  }, [value])

  const searchAddress = async () => {
    const search = query.trim()
    if (search.length < 3) return
    const key = ++geocodeKey.current
    setBusy(true)
    onGeocodingChange?.(true)
    setError('')
    try {
      const url = new URL('/api/location/geocode', window.location.origin)
      url.searchParams.set('q', search)
      const payload = await requestGeocoding(url)
      if (!Array.isArray(payload) || !payload.every(isGeocodedLocation)) {
        throw new Error('Address search returned an invalid response.')
      }
      if (key === geocodeKey.current) setResults(payload)
      if (key === geocodeKey.current && payload.length === 0) {
        setError('No matching address was found. You can still select an exact point on the map.')
      }
    } catch (caught) {
      if (key === geocodeKey.current) setError(caught instanceof Error ? caught.message : 'Address search failed.')
    } finally {
      if (key === geocodeKey.current) {
        setBusy(false)
        onGeocodingChange?.(false)
      }
    }
  }

  const suggestAddress = () => {
    if (!value) return
    setBusy(true)
    onGeocodingChange?.(true)
    setError('')
    void lookupAddress(value)
  }

  const useCurrentLocation = () => {
    setError('')
    if (!navigator.geolocation) {
      setError('This browser does not support device location. Select the location on the map instead.')
      return
    }
    const requestKey = ++geocodeKey.current
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (requestKey !== geocodeKey.current) return
        const coordinates = { lat: position.coords.latitude, lng: position.coords.longitude }
        const accuracyMeters = Number.isFinite(position.coords.accuracy)
          && position.coords.accuracy >= 0
          ? position.coords.accuracy
          : null
        setDeviceLocation({ coordinates, accuracyMeters })
        handleMapSelection(coordinates)
        onAccuracyChange?.(accuracyMeters)
      },
      (error) => {
        if (requestKey === geocodeKey.current) {
          const message = error.code === error.PERMISSION_DENIED
            ? 'Location permission was denied. Allow access in browser settings or select a point on the map.'
            : error.code === error.TIMEOUT
              ? 'Location detection timed out. Try again or select a point on the map.'
              : 'Your current location is unavailable. Try again or select a point on the map.'
          setError(message)
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  }

  return (
    <section className="space-y-3" aria-label="Select a location">
      <div role="search" aria-label="Address search" className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="location-search">Search address</label>
        <input
          id="location-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void searchAddress()
            }
          }}
          placeholder="Search a city, village, locality, address or pincode"
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <button type="button" onClick={() => void searchAddress()} disabled={busy || query.trim().length < 3} className="rounded-md border border-border px-3 py-2 text-sm font-semibold text-foreground disabled:opacity-50">
          {busy ? 'Searching…' : 'Search'}
        </button>
        <button type="button" onClick={useCurrentLocation} disabled={busy} className="rounded-md border border-border px-3 py-2 text-sm font-semibold text-foreground disabled:opacity-50">
          Use current location
        </button>
      </div>

      {results.length > 0 && (
        <ul className="max-h-40 overflow-auto rounded-md border border-border bg-card-bg" aria-label="Address search results">
          {results.map((result) => (
            <li key={`${result.lat}:${result.lng}`}>
              <button type="button" onClick={() => chooseResult(result)} className="w-full border-b border-border px-3 py-2 text-left text-sm text-foreground last:border-0 hover:bg-surface-elevated">
                <span className="block font-medium">{result.display_name}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {[result.locality, result.village, result.city, result.subdistrict, result.district, result.state, result.pincode]
                    .filter((value, index, locations) => Boolean(value) && locations.indexOf(value) === index)
                    .join(' · ')
                    || `${result.lat.toFixed(4)}, ${result.lng.toFixed(4)}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="h-[min(55vh,420px)] min-h-[280px] overflow-hidden rounded-lg border border-border">
        <MapContainer center={center} zoom={value ? 13 : emptyCenter ? 2 : 5} scrollWheelZoom className="h-full w-full">
          <MapCenter center={center} selected={Boolean(value)} />
          <FitRoute locations={routeLocations} />
          <TileLayer
            url={tileConfiguration.url}
            attribution={tileConfiguration.attribution}
            maxZoom={19}
          />
          {deviceLocation && deviceLocation.accuracyMeters !== null && (
            <Circle
              center={[deviceLocation.coordinates.lat, deviceLocation.coordinates.lng]}
              radius={deviceLocation.accuracyMeters}
              pathOptions={{ color: '#4285f4', weight: 1, fillColor: '#4285f4', fillOpacity: 0.14 }}
            />
          )}
          {deviceLocation && (
            <CircleMarker
              center={[deviceLocation.coordinates.lat, deviceLocation.coordinates.lng]}
              radius={7}
              pathOptions={{ color: '#fff', weight: 2, fillColor: '#4285f4', fillOpacity: 1 }}
            >
              <Popup>
                Current device location
                {deviceLocation.accuracyMeters !== null
                  ? ` (±${Math.round(deviceLocation.accuracyMeters)} m accuracy)`
                  : ''}
              </Popup>
            </CircleMarker>
          )}
          <MapSelection onChange={handleMapSelection} />
          {routePositions.length > 1 && (
            <Polyline
              positions={routePositions}
              pathOptions={{
                color: routeGeometry && routeGeometry.length > 1 ? '#15803d' : '#d97706',
                weight: 5,
                opacity: 0.8,
                dashArray: routeGeometry && routeGeometry.length > 1 ? undefined : '9 8',
              }}
            />
          )}
          {routeStops.map((stop) => (
            <Marker
              key={`${stop.type}-${stop.sequence}-${stop.farmer_id || stop.buyer_id || stop.verification_point_id || ''}`}
              position={[stop.location.lat, stop.location.lng]}
              icon={routeIcon(stop)}
              title={stop.type === 'pickup' ? `${stop.farmer_name || 'Farmer'} pickup`
                : stop.type === 'verification' ? `Verification point: ${stop.verification_point_name || 'Location'}`
                  : `${stop.buyer_name || 'Buyer'} delivery`}
            >
              <Popup>
                <strong>{stop.type === 'pickup' ? stop.farmer_name || 'Farmer pickup'
                  : stop.type === 'verification' ? stop.verification_point_name || 'Verification point'
                    : stop.buyer_name || 'Buyer delivery'}</strong>
                <br />
                {stop.address || 'Address unavailable'}
                {stop.products.length > 0 && (
                  <ul className="mt-1 list-disc pl-4">
                    {stop.products.map((product, index) => (
                      <li key={`${product.product_name}-${index}`}>
                        {product.product_name}: {product.quantity.toLocaleString()} {product.unit}
                      </li>
                    ))}
                  </ul>
                )}
              </Popup>
            </Marker>
          ))}
          {value && (
            <DraggableSelection
              value={value}
              onChange={handleMapSelection}
              selectionKind={selectionKind}
            />
          )}
          {points.map((point) => (
            <Marker key={point.id} position={[point.location_lat, point.location_lng]} icon={pointIcon(false)}>
              <Popup>
                <strong>{point.name}</strong>
                <br />
                {point.address}
                <br />
                {point.is_active ? 'Active' : 'Inactive'}
              </Popup>
            </Marker>
          ))}
        </MapContainer>
      </div>

      {value ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Selected coordinates: {value.lat.toFixed(6)}, {value.lng.toFixed(6)}</span>
          <button type="button" disabled={busy} onClick={() => void suggestAddress()} className="font-semibold text-primary underline disabled:opacity-50">
            Refresh address from selected point
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Click the map to select a real location. The map’s initial view is not saved as coordinates.</p>
      )}
      {deviceLocation && deviceLocation.accuracyMeters !== null && (
        <p role="status" className={`text-xs ${deviceLocation.accuracyMeters > 500 ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>
          Device location accuracy ±{Math.round(deviceLocation.accuracyMeters)} m.
          {deviceLocation.accuracyMeters > 500 ? ' This reading is imprecise; refine the selected marker before confirming.' : ''}
        </p>
      )}
      {onConfirmLocation && (
        <button
          type="button"
          onClick={onConfirmLocation}
          disabled={!value || busy}
          className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Confirm Location
        </button>
      )}
      {suggestedAddress && <p className="text-xs text-muted-foreground">Address suggestion: {suggestedAddress} (review and edit the address field before saving)</p>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {onGeocodingChange && <span className="sr-only" aria-live="polite">{busy ? 'Looking up address' : ''}</span>}
      <p className="text-[11px] text-muted-foreground">
        Address search uses submitted queries with OpenStreetMap Nominatim; map data © OpenStreetMap contributors.
      </p>
    </section>
  )
}
