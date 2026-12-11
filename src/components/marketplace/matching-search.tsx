'use client'

import { useEffect, useRef, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, Input, Button, Alert, LoadingSpinner } from '../ui'
import { MatchingCriteria, MatchingResult, SupplierMatch } from '@/services/matching'
import { MatchingResults } from './matching-results'
import { Sparkles, RotateCcw, MapPin, DollarSign, Star, SlidersHorizontal } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { ProcurementLocation } from './procurement-location'
import type { RouteCoordinates } from '@/lib/logistics/route'

interface MatchingSearchProps {
  availableProducts: Array<{ name: string; unit: string }>
  inventoryLoading: boolean
  inventoryError: boolean
  isAuthenticatedBuyer: boolean
  onOrderPlacement?: (combination: SupplierMatch[]) => void
  showFullResults?: boolean
}

function validCoordinates(value: RouteCoordinates | null): value is RouteCoordinates {
  return value !== null
    && Number.isFinite(value.lat) && value.lat >= -90 && value.lat <= 90
    && Number.isFinite(value.lng) && value.lng >= -180 && value.lng <= 180
}

function getProfileLocation(payload: unknown): { coordinates: RouteCoordinates | null; address: string } {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { coordinates: null, address: '' }
  }
  const profile = payload as Record<string, unknown>
  const latitude = profile.location_lat
  const longitude = profile.location_lng
  const lat = latitude === null || latitude === undefined || latitude === '' ? NaN : Number(latitude)
  const lng = longitude === null || longitude === undefined || longitude === '' ? NaN : Number(longitude)
  return {
    coordinates: validCoordinates({ lat, lng }) ? { lat, lng } : null,
    address: typeof profile.address === 'string' ? profile.address.trim() : '',
  }
}

export function MatchingSearch({
  availableProducts,
  inventoryLoading,
  inventoryError,
  isAuthenticatedBuyer,
  onOrderPlacement,
  showFullResults = true,
}: MatchingSearchProps) {
  const { t } = useLanguage()
  const [criteria, setCriteria] = useState<Partial<MatchingCriteria>>({
    product_name: '',
    unit: '',
    required_quantity: 0,
    max_price: undefined,
    availability_date: '',
    quality_preference: 'any',
    max_distance: undefined,
  })
  const [buyerLocation, setBuyerLocation] = useState<RouteCoordinates | null>(null)
  const [savedProfileLocation, setSavedProfileLocation] = useState<RouteCoordinates | null>(null)
  const [locationAddress, setLocationAddress] = useState('')
  const [savedProfileAddress, setSavedProfileAddress] = useState('')
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null)
  const [locationError, setLocationError] = useState('')
  const [buyerLatitude, setBuyerLatitude] = useState('')
  const [buyerLongitude, setBuyerLongitude] = useState('')
  const [result, setResult] = useState<MatchingResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const locationTouched = useRef(false)

  useEffect(() => {
    if (availableProducts.length === 0) return
    const url = new URL(window.location.href)
    const productName = url.searchParams.get('crop') ?? url.searchParams.get('productName')
    const unit = url.searchParams.get('unit')
    const quantity = Number(url.searchParams.get('quantity'))
    if (!productName) return
    const selected = availableProducts.find(product =>
      product.name === productName && (!unit || product.unit === unit),
    )
    if (!selected) return
    const timeout = window.setTimeout(() => {
      setCriteria(current => ({
        ...current,
        product_name: selected.name,
        unit: selected.unit,
        required_quantity: Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 0,
      }))
    }, 0)
    return () => window.clearTimeout(timeout)
  }, [availableProducts])

  useEffect(() => {
    if (!isAuthenticatedBuyer) return
    let active = true
    const loadBuyerLocation = async () => {
      try {
        const response = await fetch('/api/profile/buyer')
        if (!response.ok) throw new Error(`Buyer profile location request failed (${response.status}).`)
        const profile = getProfileLocation(await response.json())
        if (!active) return
        setSavedProfileLocation(profile.coordinates)
        setSavedProfileAddress(profile.address)
        if (!locationTouched.current) {
          setBuyerLocation(profile.coordinates)
          setLocationAddress(profile.address)
          setBuyerLatitude(profile.coordinates ? String(profile.coordinates.lat) : '')
          setBuyerLongitude(profile.coordinates ? String(profile.coordinates.lng) : '')
        }
        setLocationError('')
      } catch (profileError: unknown) {
        if (!active) return
        console.error('Marketplace matcher could not load the saved buyer location:', {
          message: profileError instanceof Error ? profileError.message : 'Unknown profile location error',
        })
        setLocationError('Your saved profile location could not be loaded. Select a procurement location below.')
      }
    }
    void loadBuyerLocation()
    return () => {
      active = false
    }
  }, [isAuthenticatedBuyer])

  const updateSelectedLocation = (coordinates: RouteCoordinates) => {
    locationTouched.current = true
    setBuyerLocation(coordinates)
    setBuyerLatitude(String(coordinates.lat))
    setBuyerLongitude(String(coordinates.lng))
    setLocationAddress('')
    setLocationError('')
  }

  const updateManualLocation = (latitude: string, longitude: string) => {
    locationTouched.current = true
    setBuyerLatitude(latitude)
    setBuyerLongitude(longitude)
    setLocationAddress('')
    setLocationAccuracy(null)
    const lat = latitude.trim() === '' ? NaN : Number(latitude)
    const lng = longitude.trim() === '' ? NaN : Number(longitude)
    const coordinates = { lat, lng }
    if (validCoordinates(coordinates)) {
      setBuyerLocation(coordinates)
      setLocationError('')
    } else {
      setBuyerLocation(null)
    }
  }

  const qualityOptions = [
    { value: 'any', label: 'Any Quality' },
    { value: 'A', label: 'Grade A (Premium)' },
    { value: 'B', label: 'Grade B (Good)' },
    { value: 'C', label: 'Grade C (Standard)' },
  ]
  const selectedProductIndex = availableProducts.findIndex(
    product => product.name === criteria.product_name && product.unit === criteria.unit
  )

  const handleSearch = async () => {
    if (
      !criteria.product_name ||
      !criteria.unit ||
      !Number.isSafeInteger(criteria.required_quantity) ||
      !criteria.required_quantity
    ) {
      setError(t('matching.invalid_criteria'))
      return
    }
    const hasAnyManualCoordinate = buyerLatitude.trim() !== '' || buyerLongitude.trim() !== ''
    if ((hasAnyManualCoordinate && !validCoordinates(buyerLocation))
      || (criteria.max_distance !== undefined && !validCoordinates(buyerLocation))) {
      setError(t('matching.location_coordinates_required'))
      return
    }
    if (criteria.max_distance !== undefined
      && (!Number.isFinite(criteria.max_distance) || criteria.max_distance < 0)) {
      setError(t('matching.location_coordinates_required'))
      return
    }

    setLoading(true)
    setResult(null)
    setError('')

    try {
      const searchCriteria: MatchingCriteria = {
        product_name: criteria.product_name,
        unit: criteria.unit,
        required_quantity: criteria.required_quantity,
        max_price: criteria.max_price,
        buyer_location: buyerLocation ?? undefined,
        availability_date: criteria.availability_date,
        quality_preference: criteria.quality_preference as MatchingCriteria['quality_preference'],
        max_distance: criteria.max_distance,
      }

      const response = await fetch('/api/matching/find-suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(searchCriteria),
      })

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Search failed')
      }

      const data: MatchingResult = await response.json()
      setResult(data)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to search for suppliers')
    } finally {
      setLoading(false)
    }
  }

  const handleSelectCombination = (combination: SupplierMatch[]) => {
    if (onOrderPlacement) {
      onOrderPlacement(combination)
    }
  }

  const handleResetCriteria = () => {
    setCriteria({
      product_name: '',
      unit: '',
      required_quantity: 0,
      max_price: undefined,
      availability_date: '',
      quality_preference: 'any',
      max_distance: undefined,
    })
    locationTouched.current = false
    setBuyerLocation(savedProfileLocation)
    setLocationAddress(savedProfileAddress)
    setLocationAccuracy(null)
    setLocationError('')
    setBuyerLatitude(savedProfileLocation ? String(savedProfileLocation.lat) : '')
    setBuyerLongitude(savedProfileLocation ? String(savedProfileLocation.lng) : '')
    setError('')
    setResult(null)
  }

  const handleSelectSingle = (match: SupplierMatch) => {
    if (!onOrderPlacement || !result) return
    if (
      match.available_quantity < result.criteria.required_quantity ||
      match.min_order_quantity > result.criteria.required_quantity
    ) {
      setError(t('market.invalid_order_quantity'))
      return
    }
    const allocation = {
      ...match,
      allocated_quantity: result.criteria.required_quantity,
      total_cost: result.criteria.required_quantity * match.price_per_unit,
    }
    onOrderPlacement([allocation])
  }

  return (
    <div className="space-y-8">
      {/* Search & Requirement Card */}
      <Card className="border border-border bg-card-bg shadow-sm">
        <CardHeader className="border-b border-border pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <CardTitle className="text-xl font-bold font-display text-foreground flex items-center gap-2">
                <SlidersHorizontal className="w-5 h-5 text-primary" />
                {t('matching.req_title')}
              </CardTitle>
              <CardDescription className="text-xs text-neutral-500 mt-1">
                {t('matching.req_desc')}
              </CardDescription>
            </div>
            <Button
              variant="outline" 
              size="sm" 
              onClick={handleResetCriteria}
              className="border-primary text-primary hover:bg-primary-50 dark:hover:bg-primary-950/50 shrink-0 font-medium"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              {t('matching.reset_criteria')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="pt-6">
          <div className="space-y-6">
            {/* Required Fields */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-foreground mb-2">
                  {t('matching.field_product')} <span className="text-danger">*</span>
                </label>
                <select
                  value={selectedProductIndex >= 0 ? String(selectedProductIndex) : ''}
                  onChange={(e) => {
                    const selectedProduct = availableProducts[Number(e.target.value)]
                    if (selectedProduct) {
                      setCriteria({ ...criteria, product_name: selectedProduct.name, unit: selectedProduct.unit })
                    } else {
                      setCriteria({ ...criteria, product_name: '', unit: '' })
                    }
                  }}
                  className="w-full px-3.5 py-2.5 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary bg-card-bg text-foreground cursor-pointer text-sm"
                  required
                >
                  <option value="">{t('matching.select_product')}</option>
                  {availableProducts.map((product, index) => (
                    <option key={`${product.name}-${product.unit}`} value={index}>
                      {product.name} ({product.unit})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-foreground mb-2">
                  {t('matching.field_volume')} <span className="text-danger">*</span>
                </label>
                <div className="flex">
                  <Input
                    type="number"
                    value={criteria.required_quantity || ''}
                    onChange={(e) => setCriteria({ ...criteria, required_quantity: parseFloat(e.target.value) || 0 })}
                    placeholder={t('matching.enter_whole_quantity')}
                    className="rounded-r-none"
                    required
                  />
                  <div className="px-4 py-2 border border-l-0 border-border rounded-r-lg bg-neutral-100 dark:bg-card-hover text-neutral-600 dark:text-neutral-400 font-mono text-xs flex items-center">
                    {criteria.unit || '—'}
                  </div>
                </div>
              </div>
            </div>

            {/* Optional Parameters */}
            <div className="grid grid-cols-1 md:grid-cols-5 gap-6 pt-2">
              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                  <DollarSign className="w-3.5 h-3.5 text-neutral-400" />
                  {t('matching.field_max_price')}
                </label>
                <Input
                  type="number"
                  value={criteria.max_price || ''}
                  onChange={(e) => setCriteria({ ...criteria, max_price: parseFloat(e.target.value) || undefined })}
                  placeholder={t('matching.optional_limit')}
                />
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                  <MapPin className="w-3.5 h-3.5 text-neutral-400" />
                  {t('matching.field_max_distance')}
                </label>
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={criteria.max_distance ?? ''}
                  onChange={(e) => setCriteria({
                    ...criteria,
                    max_distance: e.target.value.trim() === '' ? undefined : Number(e.target.value),
                  })}
                  placeholder={t('matching.optional_radius')}
                />
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                  <Star className="w-3.5 h-3.5 text-neutral-400" />
                  {t('matching.field_quality')}
                </label>
                <select
                  value={criteria.quality_preference}
                  onChange={(e) => setCriteria({ ...criteria, quality_preference: e.target.value as MatchingCriteria['quality_preference'] })}
                  className="w-full px-3.5 py-2.5 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary bg-card-bg text-foreground cursor-pointer text-sm"
                >
                  {qualityOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <ProcurementLocation
              value={buyerLocation}
              address={locationAddress}
              accuracyMeters={locationAccuracy}
              latitude={buyerLatitude}
              longitude={buyerLongitude}
              error={locationError}
              onChange={updateSelectedLocation}
              onAddressChange={setLocationAddress}
              onAccuracyChange={setLocationAccuracy}
              onManualCoordinatesChange={updateManualLocation}
              onClear={() => {
                locationTouched.current = true
                setBuyerLocation(null)
                setBuyerLatitude('')
                setBuyerLongitude('')
                setLocationAddress('')
                setLocationAccuracy(null)
                setLocationError('')
              }}
            />

            {/* 6 Established Factors Transparency Note */}
            <div className="p-3.5 rounded-lg bg-neutral-50 dark:bg-card-bg/60 border border-border text-xs text-neutral-600 dark:text-neutral-400 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="font-bold text-foreground flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-primary" />
                {t('matching.factors_title')}:
              </span>
              <span className="px-2 py-0.5 rounded bg-card-bg border border-border text-[11px]">1. Quantity Match</span>
              <span className="px-2 py-0.5 rounded bg-card-bg border border-border text-[11px]">2. Price Competitiveness</span>
              <span className="px-2 py-0.5 rounded bg-card-bg border border-border text-[11px]">3. Proximity Distance</span>
              <span className="px-2 py-0.5 rounded bg-card-bg border border-border text-[11px]">4. Quality Grade</span>
              <span className="px-2 py-0.5 rounded bg-card-bg border border-border text-[11px]">5. Harvest Availability</span>
              <span className="px-2 py-0.5 rounded bg-card-bg border border-border text-[11px]">6. Farmer Reliability</span>
            </div>

            <Button
              variant="primary"
              size="lg"
              className="w-full h-12 text-base font-semibold shadow-sm"
              onClick={handleSearch}
              isLoading={loading || inventoryLoading}
              disabled={inventoryLoading || inventoryError || availableProducts.length === 0}
            >
              {t('matching.run_heuristic')}
            </Button>
            {inventoryError ? (
              <Alert type="error">{t('market.inventory_unavailable')}</Alert>
            ) : !inventoryLoading && availableProducts.length === 0 ? (
              <Alert type="warning">{t('market.empty.desc')}</Alert>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {error && (
        <Alert type="error" onClose={() => setError('')}>
          {error}
        </Alert>
      )}

      {loading && (
        <div className="flex flex-col items-center justify-center py-12">
          <LoadingSpinner size="lg" />
          <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400 font-mono">
            {t('matching.evaluating')}
          </p>
        </div>
      )}

      {/* Results Display */}
      {result && showFullResults && (
        <MatchingResults
          result={result}
          onSelectCombination={handleSelectCombination}
          onSelectSingle={handleSelectSingle}
        />
      )}
    </div>
  )
}
