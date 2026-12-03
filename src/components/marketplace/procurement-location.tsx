'use client'

import { useRef } from 'react'
import dynamic from 'next/dynamic'
import { Input } from '@/components/ui'
import type { RouteCoordinates } from '@/lib/logistics/route'

const LocationPicker = dynamic(
  () => import('@/components/logistics/location-picker').then((module) => module.LocationPicker),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-lg bg-surface-elevated" /> },
)

interface ProcurementLocationProps {
  value: RouteCoordinates | null
  address: string
  accuracyMeters: number | null
  latitude: string
  longitude: string
  error?: string
  onChange: (coordinates: RouteCoordinates) => void
  onAddressChange: (address: string) => void
  onAccuracyChange: (accuracyMeters: number | null) => void
  onManualCoordinatesChange: (latitude: string, longitude: string) => void
  onClear: () => void
}

function isValidCoordinates(value: RouteCoordinates | null): value is RouteCoordinates {
  return value !== null
    && Number.isFinite(value.lat) && value.lat >= -90 && value.lat <= 90
    && Number.isFinite(value.lng) && value.lng >= -180 && value.lng <= 180
}

export function ProcurementLocation({
  value,
  address,
  accuracyMeters,
  latitude,
  longitude,
  error,
  onChange,
  onAddressChange,
  onAccuracyChange,
  onManualCoordinatesChange,
  onClear,
}: ProcurementLocationProps) {
  const mapRef = useRef<HTMLDivElement>(null)

  return (
    <section className="space-y-3" aria-label="Procurement location">
      {isValidCoordinates(value) ? (
        <div role="status" className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
          <p className="font-semibold">Location selected for this procurement</p>
          {address && <p className="mt-1">{address}</p>}
          <p className="mt-1">
            {value.lat.toFixed(6)}, {value.lng.toFixed(6)}
            {accuracyMeters !== null && ` · GPS accuracy ±${Math.round(accuracyMeters)} m`}
          </p>
        </div>
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          No procurement location selected. A location is required when you set a proximity radius.
        </p>
      )}
      {error && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">{error}</p>}

      <div ref={mapRef} tabIndex={-1} className="space-y-2">
        <h4 className="text-xs font-semibold text-foreground">Select on Map</h4>
        <LocationPicker
          value={value}
          onChange={onChange}
          onAddressSuggestion={onAddressChange}
          onAccuracyChange={onAccuracyChange}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {isValidCoordinates(value) && (
          <button
            type="button"
            onClick={() => mapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
            className="text-xs font-semibold text-primary underline"
          >
            Change Location
          </button>
        )}
        <button
          type="button"
          onClick={onClear}
          disabled={!value}
          className="text-xs font-semibold text-muted-foreground underline disabled:cursor-not-allowed disabled:opacity-50"
        >
          Clear Location
        </button>
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-muted-foreground underline">
            Advanced: enter coordinates manually
          </summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Input
              label="Buyer latitude"
              type="number"
              min="-90"
              max="90"
              step="any"
              value={latitude}
              onChange={(event) => onManualCoordinatesChange(event.target.value, longitude)}
              placeholder="Optional coordinate"
              className="text-xs h-9"
            />
            <Input
              label="Buyer longitude"
              type="number"
              min="-180"
              max="180"
              step="any"
              value={longitude}
              onChange={(event) => onManualCoordinatesChange(latitude, event.target.value)}
              placeholder="Optional coordinate"
              className="text-xs h-9"
            />
          </div>
        </details>
      </div>
    </section>
  )
}
