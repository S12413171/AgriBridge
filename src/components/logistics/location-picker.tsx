'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import type { RouteCoordinates } from '@/lib/logistics/route'
import { getMapTileConfiguration } from '@/lib/logistics/map-tiles'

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
  onAccuracyChange?: (accuracyMeters: number | null) => void
}

interface GeocodingResult {
  display_name: string
  lat: string
  lon: string
}

const geocodingCache = new Map<string, GeocodingResult[]>()
let lastGeocodingRequest = 0
let geocodingQueue = Promise.resolve()

function requestGeocoding(url: string, cacheKey: string): Promise<GeocodingResult[]> {
  const cached = geocodingCache.get(cacheKey)
  if (cached) return Promise.resolve(cached)

  const result = geocodingQueue.then(async () => {
    const delay = Math.max(0, 1100 - (Date.now() - lastGeocodingRequest))
    if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay))
    lastGeocodingRequest = Date.now()
    const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' })
    if (!response.ok) throw new Error('Address search is temporarily unavailable.')
    const payload: unknown = await response.json()
    const isGeocodingResult = (item: unknown): item is GeocodingResult =>
      typeof item === 'object' && item !== null
      && 'display_name' in item && typeof item.display_name === 'string'
      && 'lat' in item && typeof item.lat === 'string'
      && 'lon' in item && typeof item.lon === 'string'
    const records = Array.isArray(payload)
      ? payload.filter(isGeocodingResult)
      : isGeocodingResult(payload) ? [payload] : null
    if (!records) throw new Error('Address search returned an invalid response.')
    geocodingCache.set(cacheKey, records)
    if (geocodingCache.size > 50) geocodingCache.delete(geocodingCache.keys().next().value as string)
    return records
  })
  geocodingQueue = result.then(() => undefined, () => undefined)
  return result
}

function pointIcon(selected: boolean) {
  return L.divIcon({
    className: 'route-map-marker',
    html: `<span class="route-network-marker route-network-marker--${selected ? 'pickup route-network-marker--selected' : 'verification'}" aria-hidden="true"><span class="route-network-marker__dot"></span><span class="route-network-marker__label">${selected ? 'P' : 'V'}</span></span>`,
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

function DraggableSelection({
  value,
  onChange,
}: {
  value: RouteCoordinates
  onChange: (coordinates: RouteCoordinates) => void
}) {
  return (
    <Marker
      position={[value.lat, value.lng]}
      icon={pointIcon(true)}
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
  onAccuracyChange,
}: LocationPickerProps) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<GeocodingResult[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [suggestedAddress, setSuggestedAddress] = useState('')
  const tileConfiguration = getMapTileConfiguration()
  const center = useMemo<[number, number]>(() => value
    ? [value.lat, value.lng]
    : points.length > 0 ? [points[0].location_lat, points[0].location_lng] : [20.5937, 78.9629],
  [points, value])
  const geocodeKey = useRef(0)

  const lookupAddress = useCallback(async (coordinates: RouteCoordinates) => {
    const key = ++geocodeKey.current
    try {
      const url = new URL('https://nominatim.openstreetmap.org/reverse')
      url.searchParams.set('format', 'jsonv2')
      url.searchParams.set('lat', String(coordinates.lat))
      url.searchParams.set('lon', String(coordinates.lng))
      const found = await requestGeocoding(url.toString(), `reverse:${coordinates.lat.toFixed(5)},${coordinates.lng.toFixed(5)}`)
      if (key !== geocodeKey.current) return
      const address = found[0]?.display_name
      if (!address) {
        setError('No address suggestion was found. The selected coordinates are still available.')
        return
      }
      setSuggestedAddress(address)
      setQuery(address)
      onAddressSuggestion?.(address)
    } catch (caught) {
      if (key === geocodeKey.current) {
        setError(caught instanceof Error ? caught.message : 'Address lookup failed.')
      }
    } finally {
      if (key === geocodeKey.current) setBusy(false)
    }
  }, [onAddressSuggestion])

  const handleMapSelection = useCallback((coordinates: RouteCoordinates) => {
    geocodeKey.current += 1
    setBusy(true)
    setError('')
    setSuggestedAddress('')
    setQuery('')
    setResults([])
    onAccuracyChange?.(null)
    onChange(coordinates)
    void lookupAddress(coordinates)
  }, [lookupAddress, onAccuracyChange, onChange])

  const chooseResult = useCallback((result: GeocodingResult) => {
    const lat = Number(result.lat)
    const lng = Number(result.lon)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      setError('Address search returned invalid coordinates.')
      return
    }
    onChange({ lat, lng })
    onAccuracyChange?.(null)
    setSuggestedAddress(result.display_name)
    setQuery(result.display_name)
    setResults([])
    onAddressSuggestion?.(result.display_name)
    setError('')
  }, [onAddressSuggestion, onAccuracyChange, onChange])

  useEffect(() => {
    if (!value) geocodeKey.current += 1
  }, [value])

  const searchAddress = async () => {
    const search = query.trim()
    if (!search) return
    const key = ++geocodeKey.current
    setBusy(true)
    setError('')
    try {
      const url = new URL('https://nominatim.openstreetmap.org/search')
      url.searchParams.set('format', 'jsonv2')
      url.searchParams.set('limit', '5')
      url.searchParams.set('q', search)
      const found = await requestGeocoding(url.toString(), `search:${search.toLowerCase()}`)
      if (key === geocodeKey.current) setResults(found)
      if (key === geocodeKey.current && found.length === 0) setError('No matching address was found. You can still select a point on the map.')
    } catch (caught) {
      if (key === geocodeKey.current) setError(caught instanceof Error ? caught.message : 'Address search failed.')
    } finally {
      if (key === geocodeKey.current) setBusy(false)
    }
  }

  const suggestAddress = () => {
    if (!value) return
    setBusy(true)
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
        handleMapSelection({ lat: position.coords.latitude, lng: position.coords.longitude })
        if (Number.isFinite(position.coords.accuracy) && position.coords.accuracy >= 0) {
          onAccuracyChange?.(position.coords.accuracy)
        }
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
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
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
          placeholder="Search for a place or address"
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <button type="button" onClick={() => void searchAddress()} disabled={busy || !query.trim()} className="rounded-md border border-border px-3 py-2 text-sm font-semibold text-foreground disabled:opacity-50">
          {busy ? 'Searching…' : 'Search'}
        </button>
        <button type="button" onClick={useCurrentLocation} className="rounded-md border border-border px-3 py-2 text-sm font-semibold text-foreground">
          Detect My Location
        </button>
      </div>

      {results.length > 0 && (
        <ul className="max-h-40 overflow-auto rounded-md border border-border bg-card-bg" aria-label="Address search results">
          {results.map((result) => (
            <li key={`${result.lat}:${result.lon}`}>
              <button type="button" onClick={() => chooseResult(result)} className="w-full border-b border-border px-3 py-2 text-left text-sm text-foreground last:border-0 hover:bg-surface-elevated">
                {result.display_name}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="h-[min(55vh,420px)] min-h-[280px] overflow-hidden rounded-lg border border-border">
        <MapContainer center={center} zoom={value ? 13 : 5} scrollWheelZoom className="h-full w-full">
          <MapCenter center={center} selected={Boolean(value)} />
          <TileLayer
            url={tileConfiguration.url}
            attribution={tileConfiguration.attribution}
            maxZoom={19}
          />
          <MapSelection onChange={handleMapSelection} />
          {value && <DraggableSelection value={value} onChange={handleMapSelection} />}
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
            Suggest address from this point
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Click the map to select a real location. The map’s initial view is not saved as coordinates.</p>
      )}
      {suggestedAddress && <p className="text-xs text-muted-foreground">Address suggestion: {suggestedAddress} (review and edit the address field before saving)</p>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      <p className="text-[11px] text-muted-foreground">Address search by OpenStreetMap Nominatim; map data © OpenStreetMap contributors.</p>
    </section>
  )
}
