'use client'

import { useEffect, useMemo, useState } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, Popup, Polyline, TileLayer, useMap } from 'react-leaflet'
import type { RouteCoordinates, RouteStop } from '@/lib/logistics/route'
import { getMapTileConfiguration } from '@/lib/logistics/map-tiles'

export interface VerificationMapPoint {
  name: string
  address: string
  location: RouteCoordinates
  afterSequence?: number
}

interface RouteMapProps {
  stops: RouteStop[]
  routeGeometry: RouteCoordinates[] | null
  verificationPoint?: VerificationMapPoint | null
}

function FitRoute({ bounds }: { bounds: L.LatLngBoundsExpression }) {
  const map = useMap()
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      map.invalidateSize()
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 13 })
    })
    const container = map.getContainer()
    const observer = new ResizeObserver(() => map.invalidateSize({ pan: false }))
    observer.observe(container)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [bounds, map])
  return null
}

function MapControls({ bounds }: { bounds: L.LatLngBoundsExpression }) {
  const map = useMap()
  return (
    <div className="leaflet-top leaflet-right">
      <div className="leaflet-control leaflet-bar">
        <button
          type="button"
          className="route-map-fit"
          onClick={() => map.fitBounds(bounds, { padding: [28, 28], maxZoom: 13 })}
          aria-label="Fit map to all route stops"
          title="Fit route"
        >
          Fit route
        </button>
      </div>
    </div>
  )
}

function stopIcon(label: string, kind: 'pickup' | 'delivery' | 'verification') {
  const color = kind === 'delivery' ? '#047857' : kind === 'verification' ? '#b45309' : '#166534'
  return L.divIcon({
    className: 'route-map-marker',
    html: `<span style="background:${color}">${label}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
}

export function RouteMap({ stops, routeGeometry, verificationPoint }: RouteMapProps) {
  const [tileError, setTileError] = useState(false)
  const [tileRetryKey, setTileRetryKey] = useState(0)
  const tileConfiguration = getMapTileConfiguration()
  const verificationStopIsPresent = stops.some((stop) => stop.type === 'verification')
  const coordinates = useMemo(() => [
    ...stops.map((stop) => stop.location),
    ...(verificationPoint && !verificationStopIsPresent ? [verificationPoint.location] : []),
    ...(routeGeometry || []),
  ], [routeGeometry, stops, verificationPoint, verificationStopIsPresent])
  const bounds = useMemo(
    () => L.latLngBounds(coordinates.map(({ lat, lng }) => [lat, lng] as L.LatLngTuple)),
    [coordinates],
  )
  const routeStops = useMemo(() => {
    const afterSequence = verificationPoint?.afterSequence
    if (!verificationPoint || afterSequence === undefined || verificationStopIsPresent) return stops
    const insertionIndex = stops.findIndex((stop) => stop.sequence === afterSequence)
    if (insertionIndex < 0) return stops
    return [
      ...stops.slice(0, insertionIndex + 1),
      {
        sequence: afterSequence + 0.5,
        type: 'verification' as const,
        verification_point_name: verificationPoint.name,
        address: verificationPoint.address,
        location: verificationPoint.location,
        quantity_by_unit: {},
        products: [],
        cumulative_load_kg: null,
      },
      ...stops.slice(insertionIndex + 1),
    ]
  }, [stops, verificationPoint, verificationStopIsPresent])
  const routePositions = routeGeometry && routeGeometry.length > 1
    ? routeGeometry.map(({ lat, lng }) => [lat, lng] as L.LatLngTuple)
    : routeStops.map((stop) => [stop.location.lat, stop.location.lng] as L.LatLngTuple)

  if (stops.length === 0 || coordinates.length === 0 || !bounds.isValid()) return null

  return (
    <div className="min-w-0 space-y-2">
      <div className="relative h-[min(68vh,560px)] min-h-[320px] w-full min-w-0 overflow-hidden rounded-lg border border-border bg-surface-elevated sm:min-h-[380px]">
        <MapContainer
          bounds={bounds}
          boundsOptions={{ padding: [28, 28] }}
          scrollWheelZoom
          zoomControl
          className="h-full w-full"
        >
          <TileLayer
            key={tileRetryKey}
            url={tileConfiguration.url}
            attribution={tileConfiguration.attribution}
            maxZoom={19}
            eventHandlers={{
              tileerror: () => setTileError(true),
            }}
          />
          <Polyline
            positions={routePositions}
            pathOptions={{
              color: routeGeometry?.length ? '#15803d' : '#d97706',
              weight: 5,
              opacity: 0.8,
              dashArray: routeGeometry?.length ? undefined : '9 8',
            }}
          />
          {routeStops.map((stop) => (
            <Marker
              key={`${stop.type}-${stop.sequence}-${stop.farmer_id || stop.buyer_id || stop.verification_point_name || 'verification'}`}
              position={[stop.location.lat, stop.location.lng]}
              icon={stopIcon(
                stop.type === 'verification' ? 'V' : stop.type === 'delivery' ? 'D' : String(stop.sequence),
                stop.type,
              )}
            >
              <Popup>
                <strong>
                  {stop.type === 'pickup' ? `${stop.sequence}. Farmer pickup`
                    : stop.type === 'verification' ? 'Physical verification center'
                      : `${stop.sequence}. Buyer delivery`}
                </strong>
                <br />
                {stop.type === 'pickup' ? stop.farmer_name : stop.type === 'verification' ? stop.verification_point_name : stop.buyer_name}
                <br />
                {stop.address || 'Address not provided'}
                <br />
                {stop.location.lat.toFixed(5)}, {stop.location.lng.toFixed(5)}
              </Popup>
            </Marker>
          ))}
          {verificationPoint && !verificationStopIsPresent && routeStops === stops && (
            <Marker
              position={[verificationPoint.location.lat, verificationPoint.location.lng]}
              icon={stopIcon('V', 'verification')}
            >
              <Popup>
                <strong>Physical verification</strong>
                <br />
                {verificationPoint.name}
                <br />
                {verificationPoint.address}
              </Popup>
            </Marker>
          )}
          <FitRoute bounds={bounds} />
          <MapControls bounds={bounds} />
        </MapContainer>
        {tileError && (
          <div className="absolute left-3 right-3 top-3 z-[1000] flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-card-bg/95 p-3 text-sm text-foreground shadow-sm">
            <span>Map tiles could not be loaded. The route geometry and locations remain available.</span>
            <button
              type="button"
              className="rounded border border-border px-2 py-1 font-semibold hover:bg-surface-elevated"
              onClick={() => {
                setTileError(false)
                setTileRetryKey((current) => current + 1)
              }}
            >
              Retry tiles
            </button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Route legend">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-green-700" /> Numbered farmer pickups</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-emerald-700" /> Buyer delivery</span>
        {verificationPoint && <span><span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-700" /> Verification point</span>}
        <span>{routeGeometry && routeGeometry.length > 1 ? 'OSRM road geometry' : 'Haversine straight-line fallback'}</span>
      </div>
    </div>
  )
}
