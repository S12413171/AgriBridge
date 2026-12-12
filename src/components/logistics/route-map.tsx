'use client'

import { useEffect, useMemo, useState } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, Popup, Polyline, TileLayer, Tooltip, useMap } from 'react-leaflet'
import { useLanguage } from '@/contexts/LanguageContext'
import type { RouteCoordinates, RouteStop } from '@/lib/logistics/route'
import { getMapTileConfiguration } from '@/lib/logistics/map-tiles'

export interface VerificationMapPoint {
  id?: string
  name: string
  address: string
  location: RouteCoordinates
  afterSequence?: number
}

interface RouteMapProps {
  stops: RouteStop[]
  routeGeometry: RouteCoordinates[] | null
  verificationPoint?: VerificationMapPoint | null
  verificationSnapshot?: unknown[]
  historical?: boolean
}

interface RouteStopGroup {
  key: string
  stops: RouteStop[]
  location: RouteCoordinates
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

function FocusSelectedStop({ location }: { location: RouteCoordinates | null }) {
  const map = useMap()
  useEffect(() => {
    if (location) map.flyTo([location.lat, location.lng], Math.max(map.getZoom(), 13), { duration: 0.35 })
  }, [location, map])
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

function stopIcon(
  labels: Array<{ label: string; type: RouteStop['type'] }>,
  kind: 'pickup' | 'delivery' | 'verification' | 'combined',
  selected: boolean,
) {
  const labelMarkup = labels.length > 1
    ? `<span class="route-network-marker__labels">${labels.map(({ label, type }) =>
      `<span class="route-network-marker__label route-network-marker__label--${type}">${label}</span>`,
    ).join('')}</span>`
    : `<span class="route-network-marker__label route-network-marker__label--${labels[0].type}">${labels[0].label}</span>`
  return L.divIcon({
    className: 'route-map-marker',
    html: `<span class="route-network-marker route-network-marker--${kind}${selected ? ' route-network-marker--selected' : ''}" aria-hidden="true"><span class="route-network-marker__dot"></span>${labelMarkup}</span>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21],
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function verificationRecordsForStop(stop: RouteStop, snapshot: unknown[]): Record<string, unknown>[] {
  return snapshot.filter((record): record is Record<string, unknown> => {
    if (!isRecord(record)) return false
    if (stop.type === 'verification') {
      return record.location_type === 'registered_point'
        && record.verification_point_id === stop.verification_point_id
    }
    if (stop.type === 'pickup') {
      return record.location_type === 'farmer_pickup' && record.farmer_id === stop.farmer_id
    }
    return false
  })
}

function stopLabel(stop: RouteStop): { label: string; type: RouteStop['type'] } {
  return {
    label: stop.type === 'verification' ? 'V'
      : stop.type === 'delivery' ? 'D'
        : String(stop.sequence),
    type: stop.type,
  }
}

export function RouteMap({
  stops,
  routeGeometry,
  verificationPoint,
  verificationSnapshot = [],
  historical = false,
}: RouteMapProps) {
  const { t } = useLanguage()
  const [tileError, setTileError] = useState(false)
  const [tileRetryKey, setTileRetryKey] = useState(0)
  const [selectedStopKey, setSelectedStopKey] = useState<string | null>(null)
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
    if (!verificationPoint || afterSequence === undefined || verificationStopIsPresent || historical) return stops
    const insertionAfterIndex = afterSequence === 0
      ? -1
      : stops.findIndex((stop) => stop.sequence === afterSequence)
    if (afterSequence !== 0 && insertionAfterIndex < 0) return stops
    const insertionIndex = insertionAfterIndex + 1
    return [
      ...stops.slice(0, insertionIndex),
      {
        sequence: afterSequence + 0.5,
        type: 'verification' as const,
        verification_point_id: verificationPoint.id,
        verification_point_name: verificationPoint.name,
        address: verificationPoint.address,
        location: verificationPoint.location,
        quantity_by_unit: {},
        products: [],
        cumulative_load_kg: null,
      },
      ...stops.slice(insertionIndex),
    ]
  }, [stops, verificationPoint, verificationStopIsPresent, historical])
  const hasVerificationWaypoint = routeStops.some((stop) => stop.type === 'verification')
  const routePositions = routeGeometry && routeGeometry.length > 1
    ? routeGeometry.map(({ lat, lng }) => [lat, lng] as L.LatLngTuple)
    : routeStops.map((stop) => [stop.location.lat, stop.location.lng] as L.LatLngTuple)
  const stopGroups = useMemo(() => {
    const groups = new Map<string, RouteStopGroup>()
    routeStops.forEach((stop) => {
      const locationKey = `${stop.location.lat}:${stop.location.lng}`
      const existing = groups.get(locationKey)
      if (existing) {
        existing.stops.push(stop)
      } else {
        groups.set(locationKey, { key: locationKey, stops: [stop], location: stop.location })
      }
    })
    return Array.from(groups.values())
  }, [routeStops])
  const selectedStop = routeStops.find((stop) =>
    `${stop.type}:${stop.sequence}:${stop.farmer_id || stop.buyer_id || stop.verification_point_id || ''}` === selectedStopKey,
  )
  const hasValidCoordinates = coordinates.every(({ lat, lng }) =>
    Number.isFinite(lat) && lat >= -90 && lat <= 90
    && Number.isFinite(lng) && lng >= -180 && lng <= 180,
  )

  if (stops.length === 0) {
    return <p role="status" className="rounded-lg border border-border p-4 text-sm text-muted-foreground">No route stops are available for this order.</p>
  }
  if (!hasValidCoordinates || coordinates.length === 0 || !bounds.isValid()) {
    return <p role="alert" className="rounded-lg border border-warning/40 bg-warning/5 p-4 text-sm text-foreground">Route coordinates are missing or invalid. Review the saved order and location records before planning this route.</p>
  }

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
          <FocusSelectedStop location={selectedStop?.location ?? null} />
          <Polyline
            positions={routePositions}
            pathOptions={{
              color: routeGeometry?.length ? '#15803d' : '#d97706',
              weight: 5,
              opacity: 0.8,
              dashArray: routeGeometry?.length ? undefined : '9 8',
            }}
          />
          {stopGroups.map((group) => {
            const primaryStop = group.stops[0]
            const kind = group.stops.length > 1 ? 'combined' : primaryStop.type
            const labels = group.stops.map(stopLabel)
            const farmgateVerificationRecords = group.stops
              .filter((stop) => stop.type === 'pickup')
              .flatMap((stop) => verificationRecordsForStop(stop, verificationSnapshot))
            if (farmgateVerificationRecords.length > 0 && !labels.some((label) => label.type === 'verification')) {
              labels.push({ label: 'V', type: 'verification' })
            }
            const title = group.stops.map((stop) =>
              stop.type === 'pickup' ? `${stop.sequence}. Farmer pickup: ${stop.farmer_name || 'Farmer'}`
                : stop.type === 'verification' ? `Physical verification: ${stop.verification_point_name || 'Location'}`
                  : `${stop.sequence}. Buyer delivery: ${stop.buyer_name || 'Buyer'}`,
            ).concat(farmgateVerificationRecords.length > 0
              ? ['Physical verification recorded at farmer pickup']
              : []).join(' and ')
            const groupIsSelected = group.stops.some((stop) =>
              `${stop.type}:${stop.sequence}:${stop.farmer_id || stop.buyer_id || stop.verification_point_id || ''}` === selectedStopKey,
            )
            return (
            <Marker
              key={group.key}
              position={[group.location.lat, group.location.lng]}
              icon={stopIcon(labels, kind, groupIsSelected)}
              title={title}
              alt={title}
              keyboard
              riseOnHover
              eventHandlers={{
                click: () => setSelectedStopKey(
                  `${primaryStop.type}:${primaryStop.sequence}:${primaryStop.farmer_id || primaryStop.buyer_id || primaryStop.verification_point_id || ''}`,
                ),
              }}
            >
              <Popup>
                <div className="max-w-72 space-y-3">
                  {group.stops.map((stop) => (
                    <div key={`${stop.type}:${stop.sequence}:${stop.farmer_id || stop.buyer_id || stop.verification_point_id || ''}`}>
                      <strong>
                        {stop.type === 'pickup' ? `${stop.sequence}. Farmer pickup`
                          : stop.type === 'verification' ? 'Physical verification stop'
                            : `${stop.sequence}. Buyer delivery`}
                      </strong>
                      <p className="mt-1">{stop.type === 'pickup' ? stop.farmer_name : stop.type === 'verification' ? stop.verification_point_name || 'Verification location' : stop.buyer_name}</p>
                      <p>{stop.address || 'Address unavailable'}</p>
                      <p className="font-mono text-xs">{stop.location.lat.toFixed(5)}, {stop.location.lng.toFixed(5)}</p>
                      {verificationRecordsForStop(stop, verificationSnapshot).map((record, index) => (
                        <p key={`${String(record.id || 'verification')}-${index}`} className="mt-1 font-semibold">
                          Verification status: {typeof record.decision === 'string' ? record.decision : 'unknown'}
                          {stop.type === 'pickup' ? ' · Farmer pickup' : ''}
                        </p>
                      ))}
                      {stop.products.length > 0 && (
                        <ul className="mt-1 list-disc pl-4">
                          {stop.products.map((product, index) => (
                            <li key={`${product.product_name}-${product.variety || ''}-${index}`}>
                              {product.product_name}{product.variety ? ` (${product.variety})` : ''}: {product.quantity.toLocaleString()} {product.unit}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </Popup>
              <Tooltip direction="top" offset={[0, -18]}>{title}</Tooltip>
            </Marker>
            )
          })}
          {verificationPoint && !verificationStopIsPresent && routeStops === stops && (
            <Marker
              position={[verificationPoint.location.lat, verificationPoint.location.lng]}
              icon={stopIcon([{ label: 'V', type: 'verification' }], 'verification', false)}
              title={`Verification point: ${verificationPoint.name}`}
              alt={`Verification point: ${verificationPoint.name}`}
              keyboard
            >
              <Popup>
                <strong>Physical verification</strong>
                <br />
                {verificationPoint.name}
                <br />
                {verificationPoint.address}
                <br />
                <span className="font-mono text-xs">
                  {verificationPoint.location.lat.toFixed(5)}, {verificationPoint.location.lng.toFixed(5)}
                </span>
                {historical && (
                  <p className="mt-1 text-xs">{t('route_map.verification_not_in_snapshot')}</p>
                )}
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
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-lime-600" /> Farmer pickup</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-teal-500" /> Buyer delivery</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-amber-500" /> {t('route_map.verification_point')}</span>
        {routeStops.some((stop) => stop.type === 'pickup' && routeStops.some((candidate) =>
          candidate.type === 'verification'
          && candidate.location.lat === stop.location.lat
          && candidate.location.lng === stop.location.lng,
        )) && <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-gradient-to-r from-lime-600 to-amber-500" /> Shared pickup and verification location</span>}
        <span>{routeGeometry && routeGeometry.length > 1 ? 'OSRM road geometry' : 'Approximate straight-line route'}</span>
      </div>
      {!hasVerificationWaypoint && (
        <p role="status" className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm text-foreground">
          {historical
            ? verificationPoint
              ? t('route_map.verification_not_in_snapshot')
              : t('route_map.verification_unavailable')
            : verificationPoint
              ? t('route_map.verification_not_in_route')
              : t('route_map.verification_pending')}
        </p>
      )}
      <ol className="space-y-2 rounded-lg border border-border bg-card-bg p-3" aria-label="Ordered route stops">
        {routeStops.map((stop, index) => (
          <li key={`${stop.type}-${stop.sequence}-${index}`} className="text-sm">
            <button
              type="button"
              onClick={() => setSelectedStopKey(`${stop.type}:${stop.sequence}:${stop.farmer_id || stop.buyer_id || stop.verification_point_id || ''}`)}
              aria-pressed={selectedStopKey === `${stop.type}:${stop.sequence}:${stop.farmer_id || stop.buyer_id || stop.verification_point_id || ''}`}
              className="flex w-full items-start gap-3 rounded-md p-2 text-left transition hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-[10px] font-bold ${
              stop.type === 'verification' ? 'border-amber-500 bg-amber-600 text-white'
                : stop.type === 'delivery' ? 'border-teal-500 bg-teal-600 text-white'
                  : 'border-lime-600 bg-lime-700 text-white'
            }`}>
              {stop.type === 'verification' ? 'V' : stop.type === 'delivery' ? 'D' : stop.sequence}
            </span>
            <span className="min-w-0">
              <span className="block font-semibold text-foreground">
                {stop.type === 'pickup' ? stop.farmer_name || 'Farmer pickup'
                  : stop.type === 'verification' ? stop.verification_point_name || 'Physical verification'
                    : stop.buyer_name || 'Buyer delivery'}
              </span>
              <span className="block text-xs text-muted-foreground">{stop.address || 'Historical address unavailable'}</span>
              {stop.products.length > 0 && (
                <span className="block text-xs text-muted-foreground">
                  {stop.products.map((product) => `${product.product_name}: ${product.quantity} ${product.unit}`).join(' · ')}
                </span>
              )}
            </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}
