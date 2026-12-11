'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { Card, CardContent, Button, Badge, LoadingSpinner, Alert, Input } from '@/components/ui'
import { 
  Check, 
  RotateCw, 
  SlidersHorizontal, 
  FileJson, 
  MapPin, 
  ArrowRight, 
  CheckCircle2, 
  ShieldCheck, 
  Sparkles, 
  Copy, 
  CheckCheck, 
  X,
  Scale,
  Award
} from 'lucide-react'
import {
  getAllocationSummary,
  MatchingCriteria,
  MatchingResult,
  ProcurementStrategy,
  SupplierMatch,
} from '@/services/matching'
import { useLanguage } from '@/contexts/LanguageContext'
import { getCommodityImage, getCommodityAlt } from '@/lib/commodities'
import {
  getMarketplaceImageUrl,
  parseMarketplaceProducts,
  type MarketplaceProduct,
} from '@/lib/marketplace/catalog'
import { cn } from '@/lib/utils'
import { motion } from 'motion/react'
import { Reveal, StaggerContainer, StaggerItem, MotionCard } from '@/components/motion'
import type { RouteCoordinates } from '@/lib/logistics/route'
import { ProcurementLocation } from '@/components/marketplace/procurement-location'
import { useAuth } from '@/hooks/useAuth'
import { clearUserDraft, loadUserDraft, saveUserDraft } from '@/lib/storage/user-drafts'

const defaultCriteria: MatchingCriteria = {
  product_name: '',
  unit: '',
  required_quantity: 0,
  quality_preference: 'any',
  max_price: undefined,
  max_distance: undefined,
  strategy: 'balanced',
}

const MATCHING_DRAFT_ID = 'buyer-procurement'

interface MatchingDraft {
  criteria: MatchingCriteria
  paramInputs: MatchingCriteria
  showParamEditor: boolean
  selectedLocation: RouteCoordinates | null
  locationAddress: string
  paramLatitude: string
  paramLongitude: string
  allocations?: Record<string, number>
}

function isMatchingCriteria(value: unknown): value is MatchingCriteria {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const criteria = value as Record<string, unknown>
  return typeof criteria.product_name === 'string'
    && typeof criteria.unit === 'string'
    && typeof criteria.required_quantity === 'number'
    && ['any', 'A', 'B', 'C'].includes(String(criteria.quality_preference))
    && (criteria.variety === undefined || typeof criteria.variety === 'string')
    && (criteria.strategy === undefined ||
      ['balanced', 'lowest_cost', 'nearest', 'fewest_suppliers'].includes(String(criteria.strategy)))
}

function isValidProcurementCriteria(value: MatchingCriteria): boolean {
  return value.product_name.trim().length > 0
    && value.unit.trim().length > 0
    && Number.isSafeInteger(value.required_quantity)
    && value.required_quantity > 0
    && (value.variety === undefined || value.variety.trim().length > 0)
}

function criteriaMatchesInventory(criteria: MatchingCriteria, products: MarketplaceProduct[]): boolean {
  if (!isValidProcurementCriteria(criteria)) return false
  return products.some(product =>
    product.is_available &&
    product.quantity >= product.min_order_quantity &&
    product.name === criteria.product_name &&
    product.unit === criteria.unit &&
    (!criteria.variety || criteria.variety === 'any' || product.variety === criteria.variety),
  )
}

function isMatchingDraft(value: unknown): value is MatchingDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const draft = value as Record<string, unknown>
  return isMatchingCriteria(draft.criteria)
    && isMatchingCriteria(draft.paramInputs)
    && typeof draft.showParamEditor === 'boolean'
    && (draft.selectedLocation === null || (
      typeof draft.selectedLocation === 'object'
      && draft.selectedLocation !== null
      && typeof (draft.selectedLocation as Record<string, unknown>).lat === 'number'
      && typeof (draft.selectedLocation as Record<string, unknown>).lng === 'number'
    ))
    && typeof draft.locationAddress === 'string'
    && typeof draft.paramLatitude === 'string'
    && typeof draft.paramLongitude === 'string'
    && (draft.allocations === undefined ||
      (
        typeof draft.allocations === 'object'
        && draft.allocations !== null
        && !Array.isArray(draft.allocations)
        && Object.values(draft.allocations).every(value =>
          typeof value === 'number' && Number.isFinite(value) && value > 0,
        )
      ))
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
  const coordinates = validCoordinates({ lat, lng }) ? { lat, lng } : null
  return {
    coordinates,
    address: typeof profile.address === 'string' ? profile.address.trim() : '',
  }
}

export default function BuyerMatchingPage() {
  const { t } = useLanguage()
  const { user } = useAuth()

  // Supported criteria strictly matching /api/matching/find-suppliers schema
  const [criteria, setCriteria] = useState<MatchingCriteria>(defaultCriteria)
  const [paramInputs, setParamInputs] = useState<MatchingCriteria>(defaultCriteria)
  const [inventoryProducts, setInventoryProducts] = useState<MarketplaceProduct[]>([])
  const [showParamEditor, setShowParamEditor] = useState(false)
  const [showManifestModal, setShowManifestModal] = useState(false)
  const [copiedManifest, setCopiedManifest] = useState(false)
  const [selectedLocation, setSelectedLocation] = useState<RouteCoordinates | null>(null)
  const [savedProfileLocation, setSavedProfileLocation] = useState<RouteCoordinates | null>(null)
  const [locationAddress, setLocationAddress] = useState('')
  const [savedProfileAddress, setSavedProfileAddress] = useState('')
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null)
  const [locationError, setLocationError] = useState('')
  const [paramLatitude, setParamLatitude] = useState('')
  const [paramLongitude, setParamLongitude] = useState('')
  const [draftReady, setDraftReady] = useState(false)
  const [draftApplied, setDraftApplied] = useState(false)
  const [draftAccountKey, setDraftAccountKey] = useState<string | null>(null)
  const [manualAllocations, setManualAllocations] = useState<Record<string, number>>({})
  const restoredAllocations = useRef<Record<string, number>>({})

  const [result, setResult] = useState<MatchingResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [noMinimumEligibleListings, setNoMinimumEligibleListings] = useState(false)

  // Order placement state
  const [isPlacingOrder, setIsPlacingOrder] = useState(false)
  const [orderCreated, setOrderCreated] = useState<{ id: string; order_reference?: string; total_amount: number } | null>(null)
  const orderSubmission = useRef(false)

  useEffect(() => {
    if (!user) return
    const timeout = window.setTimeout(() => setDraftReady(true), 0)
    return () => window.clearTimeout(timeout)
  }, [user])

  useEffect(() => {
    if (!draftReady || !user) return
    const timeout = window.setTimeout(() => {
      const draft = loadUserDraft(user.id, user.role, MATCHING_DRAFT_ID, isMatchingDraft)
      if (draft) {
        setCriteria(draft.criteria)
        setParamInputs(draft.paramInputs)
        setShowParamEditor(draft.showParamEditor)
        setSelectedLocation(draft.selectedLocation)
        setLocationAddress(draft.locationAddress)
        setParamLatitude(draft.paramLatitude)
        setParamLongitude(draft.paramLongitude)
        restoredAllocations.current = draft.allocations ?? {}
        setManualAllocations(draft.allocations ?? {})
      }
      setDraftAccountKey(`${user.id}:${user.role}`)
      setDraftApplied(true)
    }, 0)
    return () => window.clearTimeout(timeout)
  }, [draftReady, user])

  useEffect(() => {
    if (!draftReady || !draftApplied || !user || draftAccountKey !== `${user.id}:${user.role}`) return
    const timeout = window.setTimeout(() => {
      saveUserDraft(user.id, user.role, MATCHING_DRAFT_ID, {
        criteria,
        paramInputs,
        showParamEditor,
        selectedLocation,
        locationAddress,
        paramLatitude,
        paramLongitude,
        allocations: manualAllocations,
      } satisfies MatchingDraft)
    }, 150)
    return () => window.clearTimeout(timeout)
  }, [
    criteria, draftAccountKey, draftApplied, draftReady, locationAddress, manualAllocations, paramInputs,
    paramLatitude, paramLongitude, selectedLocation, showParamEditor, user,
  ])

  const availableProducts = Array.from(new Map(
    inventoryProducts
      .filter(product => product.is_available && product.quantity >= product.min_order_quantity)
      .map(product => [`${product.name}\u0000${product.unit}`, { name: product.name, unit: product.unit }])
  ).values()).sort((a, b) => a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit))

  const availableVarieties = Array.from(new Set(
    inventoryProducts
      .filter(product =>
        product.is_available &&
        product.quantity >= product.min_order_quantity &&
        product.name === paramInputs.product_name &&
        product.unit === paramInputs.unit &&
        Boolean(product.variety),
      )
      .map(product => product.variety as string),
  )).sort((a, b) => a.localeCompare(b))

  const updateManualLocation = (latitude: string, longitude: string) => {
    setParamLatitude(latitude)
    setParamLongitude(longitude)
    setLocationAddress('')
    setLocationAccuracy(null)
    const lat = latitude.trim() === '' ? NaN : Number(latitude)
    const lng = longitude.trim() === '' ? NaN : Number(longitude)
    const coordinates = { lat, lng }
    if (validCoordinates(coordinates)) {
      setSelectedLocation(coordinates)
      setLocationAccuracy(null)
      setLocationError('')
    } else {
      setSelectedLocation(null)
    }
  }

  // Execute matching query using the real API
  const executeMatching = useCallback(async (queryCriteria: MatchingCriteria) => {
    if (!isValidProcurementCriteria(queryCriteria)) {
      setResult(null)
      setLoading(false)
      setError(t('matching.invalid_criteria'))
      setShowParamEditor(true)
      return
    }
    if (queryCriteria.max_distance !== undefined
      && (!validCoordinates(queryCriteria.buyer_location ?? null)
        || !Number.isFinite(queryCriteria.max_distance)
        || queryCriteria.max_distance < 0)) {
      setResult(null)
      setLoading(false)
      setError(t('matching.location_coordinates_required'))
      setShowParamEditor(true)
      return
    }
    try {
      setResult(null)
      const response = await fetch('/api/matching/find-suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(queryCriteria),
      })
      setError('')

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Matching query failed')
      }

      const data: MatchingResult = await response.json()
      setResult(data)
      const restored = restoredAllocations.current
      const nextAllocations = Object.keys(restored).length > 0
        ? Object.fromEntries(
            data.optimal_combination
              .filter(match => restored[match.product_id] !== undefined)
              .map(match => [match.product_id, restored[match.product_id]]),
          )
        : Object.fromEntries(
            data.optimal_combination.map(match => [match.product_id, match.allocated_quantity]),
          )
      setManualAllocations(nextAllocations)
      restoredAllocations.current = {}
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to query matching engine')
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    if (!draftApplied) return
    let active = true
    const loadLiveMatching = async () => {
      try {
        const [response, profileResponse] = await Promise.all([
          fetch('/api/inventory'),
          fetch('/api/profile/buyer').catch((profileError: unknown) => {
            console.error('Saved buyer location request failed:', {
              message: profileError instanceof Error ? profileError.message : 'Unknown profile location error',
            })
            return null
          }),
        ])
        if (!response.ok) throw new Error(`Inventory request failed with status ${response.status}.`)
        const products = parseMarketplaceProducts(await response.json())
        if (!active) return

        setInventoryProducts(products)
        let profileLocation: RouteCoordinates | null = null
        let profileAddress = ''
        if (profileResponse?.ok) {
          try {
            const profile = getProfileLocation(await profileResponse.json())
            profileLocation = profile.coordinates
            profileAddress = profile.address
          } catch (profileError: unknown) {
            console.error('Saved buyer location response was invalid:', {
              message: profileError instanceof Error ? profileError.message : 'Unknown profile response error',
            })
            setLocationError('Your saved profile location could not be read. Select a procurement location below.')
          }
        } else {
          if (profileResponse) {
            console.error('Saved buyer location request returned an error:', {
              status: profileResponse.status,
            })
          }
          setLocationError('Your saved profile location could not be loaded. Select a procurement location below.')
        }
        setSavedProfileLocation(profileLocation)
        setSavedProfileAddress(profileAddress)
        const restoredDraft = user
          ? loadUserDraft(user.id, user.role, MATCHING_DRAFT_ID, isMatchingDraft)
          : null
        const compatibleRestoredDraft = restoredDraft
          && criteriaMatchesInventory(restoredDraft.criteria, products)
          ? restoredDraft
          : null
        if (restoredDraft && !compatibleRestoredDraft && user) {
          clearUserDraft(user.id, user.role, MATCHING_DRAFT_ID)
        }

        const url = new URL(window.location.href)
        const productId = url.searchParams.get('productId') ?? url.searchParams.get('product')
        const urlProductName = url.searchParams.get('crop') ?? url.searchParams.get('productName')
        const urlUnit = url.searchParams.get('unit')
        const urlVariety = url.searchParams.get('variety')
        const urlQuantity = Number(url.searchParams.get('quantity'))
        const urlProduct = productId
          ? products.find(product => product.id === productId)
          : urlProductName
            ? products.find(product =>
                product.is_available &&
                product.name === urlProductName &&
                (!urlUnit || product.unit === urlUnit))
            : null
        const urlCriteria: MatchingCriteria | null = urlProduct
          ? {
              ...defaultCriteria,
              product_name: urlProduct.name,
              unit: urlProduct.unit,
              variety: urlVariety && urlVariety !== 'any' ? urlVariety : urlProduct.variety ?? undefined,
              required_quantity: Number.isSafeInteger(urlQuantity) && urlQuantity > 0
                ? urlQuantity
                : urlProduct.min_order_quantity,
            }
          : null

        if (compatibleRestoredDraft) {
          setSelectedLocation(compatibleRestoredDraft.selectedLocation)
          setLocationAddress(compatibleRestoredDraft.locationAddress)
        } else if (!compatibleRestoredDraft && !restoredDraft) {
          setSelectedLocation(profileLocation)
          setLocationAddress(profileAddress)
          setParamLatitude(profileLocation ? String(profileLocation.lat) : '')
          setParamLongitude(profileLocation ? String(profileLocation.lng) : '')
        }
        if (!compatibleRestoredDraft) {
          setSelectedLocation(profileLocation)
          setLocationAddress(profileAddress)
          setParamLatitude(profileLocation ? String(profileLocation.lat) : '')
          setParamLongitude(profileLocation ? String(profileLocation.lng) : '')
        }

        const activeCriteria = urlCriteria ?? compatibleRestoredDraft?.criteria
        if (!activeCriteria) {
          setLoading(false)
          setResult(null)
          setShowParamEditor(true)
          setCriteria(defaultCriteria)
          setParamInputs(defaultCriteria)
          setNoMinimumEligibleListings(false)
          return
        }

        setNoMinimumEligibleListings(false)
        const criteriaWithLocation: MatchingCriteria = !urlCriteria && compatibleRestoredDraft
          ? activeCriteria
          : {
            ...activeCriteria,
            buyer_location: profileLocation ?? undefined,
        }
        if (!compatibleRestoredDraft) {
          setCriteria(criteriaWithLocation)
          setParamInputs(criteriaWithLocation)
        }
        await executeMatching(criteriaWithLocation)
      } catch (loadError) {
        if (!active) return
        setLoading(false)
        setError(loadError instanceof Error ? loadError.message : 'Unable to load live inventory.')
      }
    }
    void loadLiveMatching()
    return () => {
      active = false
    }
  }, [draftApplied, executeMatching, user])

  const handleResetCriteria = () => {
    const resetCriteria: MatchingCriteria = {
      ...defaultCriteria,
      buyer_location: savedProfileLocation ?? undefined,
    }
    setCriteria(resetCriteria)
    setParamInputs(resetCriteria)
    setSelectedLocation(savedProfileLocation)
    setLocationAddress(savedProfileAddress)
    setLocationAccuracy(null)
    setLocationError('')
    setParamLatitude(savedProfileLocation ? String(savedProfileLocation.lat) : '')
    setParamLongitude(savedProfileLocation ? String(savedProfileLocation.lng) : '')
    setResult(null)
    setShowParamEditor(true)
    restoredAllocations.current = {}
    setManualAllocations({})
    setLoading(false)
    setError('')
    setNoMinimumEligibleListings(false)
  }

  // Submit parameter adjustments
  const handleApplyParams = (e: React.FormEvent) => {
    e.preventDefault()
    if (!paramInputs.product_name || !paramInputs.unit) {
      setError(t('matching.select_product'))
      return
    }
    if (!Number.isSafeInteger(paramInputs.required_quantity) || paramInputs.required_quantity <= 0) {
      setError(t('matching.invalid_criteria'))
      return
    }
    const compatibleListings = inventoryProducts.filter(product =>
      product.is_available &&
      product.quantity > 0 &&
      product.name === paramInputs.product_name &&
      product.unit === paramInputs.unit &&
      (!paramInputs.variety || paramInputs.variety === 'any' || product.variety === paramInputs.variety),
    )
    if (compatibleListings.length === 0) {
      setError(t('matching.no_matches'))
      return
    }
    const combinedStock = compatibleListings.reduce((sum, product) => sum + product.quantity, 0)
    if (combinedStock < paramInputs.required_quantity) {
      setError(t('matching.insufficient_stock'))
      return
    }
    const canMeetMinimum = compatibleListings.some(product =>
      product.quantity >= Math.ceil(product.min_order_quantity)
      && paramInputs.required_quantity >= Math.ceil(product.min_order_quantity),
    )
    if (!canMeetMinimum) {
      setError(t('matching.moq_constraint'))
      return
    }
    const hasAnyManualCoordinate = paramLatitude.trim() !== '' || paramLongitude.trim() !== ''
    if ((hasAnyManualCoordinate && !validCoordinates(selectedLocation))
      || (paramInputs.max_distance !== undefined && !validCoordinates(selectedLocation))) {
      setError(t('matching.location_coordinates_required'))
      return
    }
    if (paramInputs.max_distance !== undefined
      && (!Number.isFinite(paramInputs.max_distance) || paramInputs.max_distance < 0)) {
      setError(t('matching.location_coordinates_required'))
      return
    }
    const updatedCriteria: MatchingCriteria = {
      ...paramInputs,
      buyer_location: selectedLocation ?? undefined,
    }
    setCriteria(updatedCriteria)
    setShowParamEditor(false)
    setLoading(true)
    setResult(null)
    setError('')
    setNoMinimumEligibleListings(false)
    restoredAllocations.current = {}
    setManualAllocations({})
    executeMatching(updatedCriteria)
  }

  // Execute real order creation
  const handleCreateConsolidatedOrder = async (matches: SupplierMatch[]) => {
    if (orderSubmission.current) return
    if (!matches || matches.length === 0) return
    const allocationSummary = getAllocationSummary(matches, criteria.required_quantity)
    if (!allocationSummary.is_complete || allocationSummary.has_invalid_allocation ||
      allocationSummary.is_overallocated) {
      setError(t('market.invalid_order_quantity'))
      return
    }
    orderSubmission.current = true
    setIsPlacingOrder(true)
    setError('')

    try {
      const items = matches.map(match => ({
        product_id: match.product_id,
        quantity: match.allocated_quantity,
      }))

      const response = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          delivery_address: locationAddress.trim() || null,
          delivery_lat: criteria.buyer_location?.lat,
          delivery_lng: criteria.buyer_location?.lng,
          notes: 'Multi-supplier consolidated procurement order',
          idempotency_key: `matching-${crypto.randomUUID()}`,
        }),
      })

      if (response.ok) {
        const order = await response.json()
        const totalAmount = Number(order.total_amount)
        if (!Number.isFinite(totalAmount)) throw new Error('The order response did not include a valid total amount.')
        setOrderCreated({
          id: order.id,
          order_reference: typeof order.order_reference === 'string' ? order.order_reference : undefined,
          total_amount: totalAmount,
        })
        if (user) clearUserDraft(user.id, user.role, MATCHING_DRAFT_ID)
        try {
          const inventoryResponse = await fetch('/api/inventory', { cache: 'no-store' })
          if (!inventoryResponse.ok) throw new Error('Inventory refresh failed')
          setInventoryProducts(parseMarketplaceProducts(await inventoryResponse.json()))
          await executeMatching(criteria)
        } catch (refreshError) {
          console.error('Order placed but matching inventory refresh failed:', {
            message: refreshError instanceof Error ? refreshError.message : 'Unknown inventory refresh error',
          })
          setError('The order was placed, but inventory could not be refreshed. Reload the page to see current stock.')
        }
      } else {
        const errData = await response.json()
        throw new Error(errData.error || 'Failed to place order')
      }
    } catch (err: unknown) {
      console.error('Order dispatch error:', err)
      setError(err instanceof Error ? err.message : 'Failed to place order')
    } finally {
      orderSubmission.current = false
      setIsPlacingOrder(false)
    }
  }

  // Copy raw manifest JSON
  const handleCopyManifest = () => {
    if (!result) return
    navigator.clipboard.writeText(JSON.stringify(result, null, 2))
    setCopiedManifest(true)
    setTimeout(() => setCopiedManifest(false), 2000)
  }

  const allocationMatches = useMemo(() => (
    result?.matches
      .filter(match => manualAllocations[match.product_id] !== undefined)
      .map(match => ({
        ...match,
        allocated_quantity: manualAllocations[match.product_id],
        total_cost: manualAllocations[match.product_id] * match.price_per_unit,
      })) ?? []
  ), [manualAllocations, result])
  const allocationSummary = getAllocationSummary(allocationMatches, criteria.required_quantity)
  const fulfilledQuantity = allocationSummary.allocated_quantity
  const targetQuantity = criteria.required_quantity
  const fulfillmentPercentage = allocationSummary.fulfilment_percentage
  const totalCost = allocationSummary.produce_subtotal

  const optimalCombination = allocationMatches
  const reserveMatches = (result?.matches || []).filter(
    m => !optimalCombination.some(opt => opt.product_id === m.product_id)
  )

  const updateAllocation = (productId: string, value: number) => {
    setManualAllocations(current => ({ ...current, [productId]: value }))
  }

  const removeAllocation = (productId: string) => {
    setManualAllocations(current => {
      const next = { ...current }
      delete next[productId]
      return next
    })
  }

  const addAllocation = (match: SupplierMatch) => {
    setManualAllocations(current => ({
      ...current,
      [match.product_id]: Math.ceil(match.min_order_quantity),
    }))
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* 1. Header & Navigation Controls */}
      <Reveal>
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-border pb-5">
        <div>
          <nav className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
            <Link href="/" className="hover:text-foreground transition-colors">{t('nav.title')}</Link>
            <span>/</span>
            <Link href="/buyer" className="hover:text-foreground transition-colors">{t('portal.buyer_portal')}</Link>
            <span>/</span>
            <span className="text-foreground font-medium">{t('portal.supplier_matching')}</span>
            <span>/</span>
            <span className="font-mono text-primary font-bold">
              {criteria.product_name
                ? `${criteria.product_name} · ${criteria.required_quantity} ${criteria.unit}`
                : t('matching.no_product_selected')}
            </span>
          </nav>
          <h1 className="text-2xl sm:text-3xl font-bold font-display text-foreground tracking-tight">
            {t('matching.workspace_title')}
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1 max-w-3xl leading-relaxed">
            {t('matching.workspace_subtitle')}
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={handleResetCriteria}
            disabled={inventoryProducts.length === 0}
            className="border-border text-foreground hover:bg-neutral-100 dark:hover:bg-card-hover text-xs font-semibold"
          >
            <RotateCw className="w-3.5 h-3.5 mr-1.5 text-primary" />
            {t('matching.reset_criteria')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowParamEditor(!showParamEditor)}
            className="border-border text-foreground hover:bg-neutral-100 dark:hover:bg-card-hover text-xs font-semibold"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 mr-1.5" />
            {showParamEditor ? t('matching.btn_hide_params') : t('matching.btn_modify_params')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowManifestModal(true)}
            className="border-border text-foreground hover:bg-neutral-100 dark:hover:bg-card-hover text-xs font-semibold"
          >
            <FileJson className="w-3.5 h-3.5 mr-1.5" />
            {t('matching.btn_export_manifest')}
          </Button>
        </div>
      </div>
      </Reveal>

      {/* Order Created Success Banner */}
      {orderCreated && (
        <Alert type="success" onClose={() => setOrderCreated(null)}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
            <div>
              <strong className="block font-semibold">{t('matching.order_placed_alert')} {orderCreated.order_reference || 'Order reference unavailable'}</strong>
              <span className="text-xs font-mono">{t('matching.total_proc_val')}: ₹{orderCreated.total_amount.toLocaleString()}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Link href="/buyer/orders">
                <Button size="sm" variant="primary" className="text-xs">
                  {t('matching.view_orders_btn')}
                </Button>
              </Link>
              <Link href="/buyer/route">
                <Button size="sm" variant="outline" className="text-xs">
                  {t('matching.view_route_btn')}
                </Button>
              </Link>
            </div>
          </div>
        </Alert>
      )}

      {/* Error Banner */}
      {(error || noMinimumEligibleListings) && (
        <Alert type={noMinimumEligibleListings ? 'warning' : 'error'} onClose={() => {
          setError('')
          setNoMinimumEligibleListings(false)
        }}>
          {noMinimumEligibleListings ? t('matching.no_live_listings_minimum') : error}
        </Alert>
      )}
      {result && result.excluded_missing_coordinates > 0 && (
        <Alert type="info">
          {result.excluded_missing_coordinates} otherwise eligible supplier(s) were excluded because valid coordinates are missing for the distance filter.
        </Alert>
      )}
      {result && result.matches.length === 0 && (
        <Alert type="warning">{t('matching.no_matches')}</Alert>
      )}

      {/* Inline Parameter Modification Drawer */}
      {showParamEditor && (
        <Card className="border border-border bg-card-bg shadow-sm">
          <CardContent className="p-5">
            <form onSubmit={handleApplyParams} className="space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <h3 className="font-display font-bold text-sm text-foreground flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-primary" />
                  {t('matching.req_title')}
                </h3>
                <span className="text-xs text-muted-foreground">{t('matching.weights_frozen_note')}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div>
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('matching.field_product')} *
                  </label>
                  <select
                    value={(() => {
                      const index = availableProducts.findIndex(
                        product => product.name === paramInputs.product_name && product.unit === paramInputs.unit
                      )
                      return index < 0 ? '' : String(index)
                    })()}
                    onChange={(e) => {
                      const selectedProduct = availableProducts[Number(e.target.value)]
                      if (selectedProduct) {
                        setParamInputs({
                          ...paramInputs,
                          product_name: selectedProduct.name,
                          unit: selectedProduct.unit,
                          variety: undefined,
                        })
                      } else {
                        setParamInputs({ ...paramInputs, product_name: '', unit: '' })
                      }
                    }}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground focus:ring-1 focus:ring-primary text-xs"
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
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('matching.field_variety')}
                  </label>
                  <select
                    value={paramInputs.variety ?? 'any'}
                    onChange={(e) => setParamInputs({
                      ...paramInputs,
                      variety: e.target.value === 'any' ? undefined : e.target.value,
                    })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground focus:ring-1 focus:ring-primary text-xs"
                    disabled={!paramInputs.product_name}
                  >
                    <option value="any">{t('matching.any_variety')}</option>
                    {availableVarieties.map(variety => (
                      <option key={variety} value={variety}>{variety}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('matching.field_volume')} *
                  </label>
                  <Input
                    type="number"
                    value={paramInputs.required_quantity || ''}
                    onChange={(e) => setParamInputs({
                      ...paramInputs,
                      required_quantity: e.target.value.trim() === '' ? 0 : Number(e.target.value),
                    })}
                    placeholder={t('matching.enter_whole_quantity')}
                    className="text-xs h-9"
                    required
                  />
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('market.table.grade')}
                  </label>
                  <select
                    value={paramInputs.quality_preference || 'any'}
                    onChange={(e) => setParamInputs({ ...paramInputs, quality_preference: e.target.value as MatchingCriteria['quality_preference'] })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground focus:ring-1 focus:ring-primary text-xs"
                  >
                    <option value="any">Any Grade</option>
                    <option value="A">Grade A (Premium)</option>
                    <option value="B">Grade B (Good)</option>
                    <option value="C">Grade C (Standard)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('matching.field_budget')}
                  </label>
                  <Input
                    type="number"
                    value={paramInputs.max_price || ''}
                    onChange={(e) => setParamInputs({ ...paramInputs, max_price: parseFloat(e.target.value) || undefined })}
                    placeholder={`${t('matching.optional_limit')} ₹/${paramInputs.unit || 'unit'}`}
                    className="text-xs h-9"
                  />
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('matching.field_radius')}
                  </label>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={paramInputs.max_distance ?? ''}
                    onChange={(e) => setParamInputs({
                      ...paramInputs,
                      max_distance: e.target.value.trim() === '' ? undefined : Number(e.target.value),
                    })}
                    placeholder={t('matching.optional_radius')}
                    className="text-xs h-9"
                  />
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-muted-foreground mb-1">
                    {t('matching.field_strategy')}
                  </label>
                  <select
                    value={paramInputs.strategy ?? 'balanced'}
                    onChange={(e) => setParamInputs({
                      ...paramInputs,
                      strategy: e.target.value as ProcurementStrategy,
                    })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground focus:ring-1 focus:ring-primary text-xs"
                  >
                    <option value="balanced">{t('matching.strategy_balanced')}</option>
                    <option value="lowest_cost">{t('matching.strategy_lowest_cost')}</option>
                    <option value="nearest">{t('matching.strategy_nearest')}</option>
                    <option value="fewest_suppliers">{t('matching.strategy_fewest')}</option>
                  </select>
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <ProcurementLocation
                    value={selectedLocation}
                    address={locationAddress}
                    accuracyMeters={locationAccuracy}
                    latitude={paramLatitude}
                    longitude={paramLongitude}
                    error={locationError}
                    onChange={(coordinates) => {
                      setSelectedLocation(coordinates)
                      setParamLatitude(String(coordinates.lat))
                      setParamLongitude(String(coordinates.lng))
                      setLocationAddress('')
                      setLocationError('')
                    }}
                    onAddressChange={setLocationAddress}
                    onAccuracyChange={setLocationAccuracy}
                    onManualCoordinatesChange={updateManualLocation}
                    onClear={() => {
                      setSelectedLocation(null)
                      setParamLatitude('')
                      setParamLongitude('')
                      setLocationAddress('')
                      setLocationAccuracy(null)
                      setLocationError('')
                    }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowParamEditor(false)}>
                  {t('matching.btn_close')}
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  {t('matching.apply_changes')}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Loading Skeleton */}
      {loading && !result && (
        <div className="flex flex-col items-center justify-center py-20">
          <LoadingSpinner size="lg" />
          <p className="mt-4 text-sm font-mono text-muted-foreground">
            {t('matching.evaluating')}
          </p>
        </div>
      )}

      {/* PRIMARY B2B PROCUREMENT TWO-COLUMN WORKSPACE */}
      {result && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* ===================================================================== */}
          {/* LEFT COLUMN: Requirement Brief & Aggregated Consolidation (5 Columns) */}
          {/* ===================================================================== */}
          <div className="lg:col-span-5 space-y-6">
            {/* 1. Buyer Requirement Card */}
            <Reveal delay={0.05}>
            <Card className="border border-border bg-card-bg shadow-sm">
              <CardContent className="p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-primary" />
                    <span className="font-display font-semibold text-xs tracking-wider uppercase text-muted-foreground">
                      {t('matching.req_target')}
                    </span>
                  </div>
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-neutral-100 dark:bg-card-hover text-foreground">
                    {`${criteria.product_name} · ${criteria.required_quantity} ${criteria.unit}`}
                  </span>
                </div>

                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="font-display font-bold text-xl text-foreground">
                      {criteria.product_name}
                      {criteria.variety ? ` — ${criteria.variety}` : ''}
                      {' — '}
                      {criteria.quality_preference === 'any'
                        ? t('matching.any_grade')
                        : `${t('matching.grade')} ${criteria.quality_preference}`}
                    </h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {t('matching.strategy_label')}: {t(`matching.strategy_${criteria.strategy ?? 'balanced'}`)}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="block font-mono text-2xl font-bold text-primary dark:text-[#8FBF2E] leading-tight">
                      {criteria.required_quantity} <span className="text-sm font-medium">{criteria.unit}</span>
                    </span>
                    <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">
                      {t('matching.total_demand')}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-lg border border-border bg-neutral-50/70 dark:bg-card-bg/60 text-xs space-y-1">
                  <div className="flex items-center gap-1.5 text-foreground font-semibold">
                    <MapPin className="w-4 h-4 text-primary shrink-0" />
                    <span>{t('matching.delivery_dest')}: {t('matching.delivery_location')}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground pl-5 font-mono">
                    {criteria.buyer_location
                      ? `${criteria.buyer_location.lat}, ${criteria.buyer_location.lng}`
                      : t('matching.delivery_location_not_provided')}
                  </div>
                </div>
              </CardContent>
            </Card>
            </Reveal>

            {/* 2. Volume Allocation Progress Meter & Visual Flow */}
            <Reveal delay={0.1}>
            <Card className="border border-border bg-card-bg shadow-sm">
              <CardContent className="p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-display font-semibold text-xs tracking-wider uppercase text-muted-foreground">
                    {t('matching.vol_status')}
                  </h3>
                  <span className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold font-mono border',
                    fulfillmentPercentage === 100 
                      ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                      : 'bg-amber-50 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                  )}>
                    <Check className="w-3.5 h-3.5" />
                    {fulfillmentPercentage}% {t('matching.demand_fulfilled')} ({fulfilledQuantity} / {targetQuantity} {criteria.unit})
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/60 border border-border text-xs space-y-2">
                  <span className="font-bold text-[11px] uppercase tracking-wider text-muted-foreground block">
                    {t('matching.consolidation_flow')}:
                  </span>
                  <div className="flex items-center gap-2 text-xs font-mono overflow-x-auto pb-1">
                    <span className="px-2 py-1 rounded bg-card-bg border border-border font-bold text-foreground shrink-0">
                      {targetQuantity} {criteria.unit} {t('matching.flow_required')}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                    <div className="flex items-center gap-1 shrink-0">
                      {optimalCombination.map((match, idx) => (
                        <span key={match.product_id} className="inline-flex items-center gap-1 px-2 py-1 rounded bg-card-bg border border-border">
                          <span className={cn('w-2 h-2 rounded-full', idx === 0 ? 'bg-primary' : 'bg-[#8FBF2E]')} />
                          <span className="font-semibold text-foreground">{match.farmer_name.split(' ')[0]}</span>
                          <span className="text-muted-foreground">({match.allocated_quantity} {match.unit})</span>
                          {idx < optimalCombination.length - 1 && <span className="font-bold text-muted-foreground ml-1">+</span>}
                        </span>
                      ))}
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                    <span className="px-2 py-1 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 font-bold shrink-0">
                      {fulfilledQuantity} {criteria.unit} {t('matching.flow_fulfilled')}
                    </span>
                  </div>
                </div>

                {/* Segmented Allocation Bar */}
                <div className="space-y-2">
                  <div className="h-5 w-full bg-neutral-200 dark:bg-card-hover rounded-lg overflow-hidden flex p-0.5 gap-0.5">
                    {optimalCombination.map((match, idx) => {
                      const share = fulfilledQuantity > 0
                        ? Math.round((match.allocated_quantity / fulfilledQuantity) * 100)
                        : 0
                      const isPrimary = idx === 0
                      return (
                        <motion.div
                          key={match.product_id}
                          initial={{ width: 0 }}
                          animate={{ width: `${share}%` }}
                          transition={{ duration: 0.6, ease: [0.21, 0.47, 0.32, 0.98] }}
                          className={cn(
                            'h-full rounded flex items-center justify-between px-2 text-[10px] font-mono font-semibold transition-all',
                            isPrimary ? 'bg-primary text-white' : 'bg-[#8FBF2E] text-neutral-900'
                          )}
                          title={`${match.farmer_name}: ${match.allocated_quantity} ${match.unit} (${share}%)`}
                        >
                          <span className="truncate">{match.farmer_name}</span>
                          <span>{match.allocated_quantity} {match.unit}</span>
                        </motion.div>
                      )
                    })}
                  </div>

                  {/* Share Legend Grid */}
                  <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                    {optimalCombination.map((match, idx) => {
                      const share = fulfilledQuantity > 0
                        ? Math.round((match.allocated_quantity / fulfilledQuantity) * 100)
                        : 0
                      const isPrimary = idx === 0
                      return (
                        <div key={match.product_id} className="flex items-start gap-2">
                          <span className={cn('w-3 h-3 rounded mt-0.5 shrink-0', isPrimary ? 'bg-primary' : 'bg-[#8FBF2E]')} />
                          <div>
                            <p className="font-semibold text-foreground leading-tight">{match.farmer_name}</p>
                            <p className="text-[11px] text-muted-foreground font-mono">
                              {match.allocated_quantity} {match.unit} • {share}% share (₹{match.price_per_unit}/{match.unit})
                            </p>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border flex items-center gap-2 text-xs text-muted-foreground">
                  <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                  <span>{t('matching.allocation_note')}</span>
                </div>
              </CardContent>
            </Card>
            </Reveal>

            {/* 3. Consolidated Settlement & Intermediary Impact Card */}
            <Reveal delay={0.15}>
            <Card className="border border-border bg-card-bg shadow-sm">
              <CardContent className="p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <h3 className="font-display font-bold text-sm text-foreground">
                    {t('matching.settlement_title')}
                  </h3>
                  <span className="text-[10px] font-mono text-muted-foreground">
                    {t('matching.deterministic_alloc')}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border">
                    <span className="text-[11px] text-muted-foreground block mb-1">
                      {t('matching.requested_quantity')}
                    </span>
                    <span className="font-mono font-bold text-lg text-foreground block leading-none">
                      {targetQuantity} {criteria.unit}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border">
                    <span className="text-[11px] text-muted-foreground block mb-1">
                      {t('matching.allocated_quantity')}
                    </span>
                    <span className="font-mono font-bold text-lg text-foreground block leading-none">
                      {fulfilledQuantity} {criteria.unit}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border">
                    <span className="text-[11px] text-muted-foreground block mb-1">
                      {t('matching.remaining_quantity')}
                    </span>
                    <span className="font-mono font-bold text-lg text-foreground block leading-none">
                      {allocationSummary.remaining_quantity} {criteria.unit}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border">
                    <span className="text-[11px] text-muted-foreground block mb-1">
                      {t('matching.selected_suppliers')}
                    </span>
                    <span className="font-mono font-bold text-lg text-foreground block leading-none">
                      {allocationSummary.selected_supplier_count}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border">
                    <span className="text-[11px] text-muted-foreground block mb-1">
                      {t('matching.produce_subtotal')}
                    </span>
                    <span className="font-mono font-bold text-lg text-foreground block leading-none">
                      ₹{totalCost.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border">
                    <span className="text-[11px] text-muted-foreground block mb-1">
                      {t('matching.weighted_average')}
                    </span>
                    <span className="font-mono font-bold text-lg text-foreground block leading-none">
                      ₹{allocationSummary.weighted_average_unit_price.toFixed(2)} / {criteria.unit}
                    </span>
                  </div>
                </div>

                <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 pt-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span>{t('matching.logistics_unavailable')}</span>
                </div>

                {!allocationSummary.is_complete && (
                  <Alert type="warning">
                    {allocationSummary.is_overallocated
                      ? t('matching.overallocated_warning')
                      : allocationSummary.has_invalid_allocation
                        ? t('matching.invalid_allocation_warning')
                        : t('matching.incomplete_warning')}
                  </Alert>
                )}

                <div className="rounded-lg border border-border bg-card-bg p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-foreground">
                      {t('matching.order_review')}
                    </span>
                    <Badge variant={allocationSummary.is_complete ? 'success' : 'warning'} size="sm">
                      {allocationSummary.is_complete
                        ? t('matching.fulfilment_complete')
                        : t('matching.fulfilment_partial')}
                    </Badge>
                  </div>
                  <div className="space-y-1 text-xs">
                    {optimalCombination.map(match => (
                      <div key={match.product_id} className="flex items-center justify-between gap-3">
                        <span className="truncate text-muted-foreground">{match.farmer_name}</span>
                        <span className="font-mono text-foreground">
                          {match.allocated_quantity} {match.unit} · ₹
                          {(match.allocated_quantity * match.price_per_unit).toLocaleString(undefined, {
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                    ))}
                    <div className="flex items-start justify-between gap-3 border-t border-border pt-2">
                      <span className="text-muted-foreground">{t('matching.delivery_dest')}</span>
                      <span className="max-w-[70%] text-right font-mono text-foreground">
                        {locationAddress.trim() || (criteria.buyer_location
                          ? `${criteria.buyer_location.lat}, ${criteria.buyer_location.lng}`
                          : t('matching.delivery_location_not_provided'))}
                      </span>
                    </div>
                  </div>
                </div>

                <Button
                  variant="primary"
                  size="lg"
                  className="w-full h-12 text-sm font-bold shadow-md active:scale-98"
                  onClick={() => handleCreateConsolidatedOrder(optimalCombination)}
                  isLoading={isPlacingOrder}
                  disabled={!allocationSummary.is_complete || isPlacingOrder}
                >
                  <span>{t('matching.btn_proceed_order')}</span>
                  <ArrowRight className="w-4 h-4 ml-1.5" />
                </Button>
              </CardContent>
            </Card>
            </Reveal>
          </div>

          {/* ========================================================================= */}
          {/* RIGHT COLUMN: Evaluation Breakdown, Allocated Lots, Candidates (7 Columns) */}
          {/* ========================================================================= */}
          <div className="lg:col-span-7 space-y-6">
            {/* 4. Supplier Evaluation Breakdown (Heuristic Weights - FROZEN, NON-EDITABLE) */}
            <Reveal delay={0.08}>
            <div className="bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/80 rounded-xl p-4 space-y-3 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-emerald-200/70 dark:border-emerald-800/60 pb-2.5">
                <div className="flex items-center gap-2">
                  <Scale className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span className="font-display font-bold text-xs uppercase tracking-wide text-emerald-950 dark:text-emerald-200">
                    {t('matching.eval_section_title')}
                  </span>
                </div>
                <span className="text-[11px] font-mono text-emerald-800 dark:text-emerald-300 font-semibold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60">
                  {t('matching.eval_subtitle')}
                </span>
              </div>

              {/* Informational criteria grid (Frozen Weights) */}
              <div className="p-3 rounded-lg bg-card-bg border border-emerald-200/80 dark:border-emerald-900 shadow-inner">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-medium">
                  <div className="flex items-center justify-between p-2 rounded bg-neutral-50 dark:bg-card-bg/60 text-foreground border border-border">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                      {t('matching.factor_qty')}
                    </span>
                    <span className="font-mono font-bold text-[11px] text-muted-foreground">20 {t('matching.pts_max')}</span>
                  </div>

                  <div className="flex items-center justify-between p-2 rounded bg-neutral-50 dark:bg-card-bg/60 text-foreground border border-border">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                      {t('matching.factor_price')}
                    </span>
                    <span className="font-mono font-bold text-[11px] text-muted-foreground">20 {t('matching.pts_max')}</span>
                  </div>

                  <div className="flex items-center justify-between p-2 rounded bg-neutral-50 dark:bg-card-bg/60 text-foreground border border-border">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                      {t('matching.factor_dist')}
                    </span>
                    <span className="font-mono font-bold text-[11px] text-muted-foreground">20 {t('matching.pts_max')}</span>
                  </div>

                  <div className="flex items-center justify-between p-2 rounded bg-neutral-50 dark:bg-card-bg/60 text-foreground border border-border">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                      {t('matching.factor_qual')}
                    </span>
                    <span className="font-mono font-bold text-[11px] text-muted-foreground">15 {t('matching.pts_max')}</span>
                  </div>

                  <div className="flex items-center justify-between p-2 rounded bg-neutral-50 dark:bg-card-bg/60 text-foreground border border-border">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                      {t('matching.factor_avail')}
                    </span>
                    <span className="font-mono font-bold text-[11px] text-muted-foreground">15 {t('matching.pts_max')}</span>
                  </div>

                  <div className="flex items-center justify-between p-2 rounded bg-neutral-50 dark:bg-card-bg/60 text-foreground border border-border">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                      {t('matching.factor_rel')}
                    </span>
                    <span className="font-mono font-bold text-[11px] text-muted-foreground">10 {t('matching.pts_max')}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-emerald-900 dark:text-emerald-300">
                <span className="text-[10px] text-emerald-800 dark:text-emerald-400">
                  {t('matching.weights_frozen_note')}
                </span>
                <span className="font-mono text-[10px] font-bold">Consolidation Engine</span>
              </div>
            </div>
            </Reveal>

            {/* 5. Allocated Supplier Cards (From real optimal_combination) */}
            <StaggerContainer className="space-y-4">
              {optimalCombination.map((match, index) => {
                const isFirst = index === 0
                const sharePercent = fulfilledQuantity > 0
                  ? Math.round((match.allocated_quantity / fulfilledQuantity) * 100)
                  : 0
                const lotSubtotal = match.allocated_quantity * match.price_per_unit

                return (
                  <StaggerItem key={match.product_id}>
                  <MotionCard
                    className={cn(
                      'border-2 rounded-xl p-5 shadow-sm space-y-4 transition-all bg-card-bg',
                      isFirst 
                        ? 'border-primary/50 dark:border-primary-700/80' 
                        : 'border-[#8FBF2E]/60 dark:border-[#8FBF2E]/50'
                    )}
                  >
                    {/* Top Status & Allocation Badge */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-200 font-display font-bold text-xs">
                          <Award className="w-3.5 h-3.5" />
                          {t('matching.allocated_supplier')}
                        </span>
                        <Badge variant="outline" size="sm">
                          {t('matching.rank_match')} #{index + 1}
                        </Badge>
                      </div>

                      <span className={cn(
                        'px-3 py-1 rounded-full text-xs font-mono font-bold tracking-wide uppercase flex items-center gap-1 shadow-xs',
                        isFirst ? 'bg-primary text-white' : 'bg-[#8FBF2E] text-neutral-900'
                      )}>
                        <Check className="w-3.5 h-3.5" />
                        {isFirst
                          ? `${t('matching.allocated_pill')}: ${match.allocated_quantity} ${match.unit}`
                          : `${t('matching.deficit_pill')}: ${match.allocated_quantity} ${match.unit}`}
                      </span>
                    </div>

                    {/* Producer Information & Commodity Image */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-3">
                      <div className="flex items-center gap-3">
                        <div className="relative w-12 h-12 rounded-lg overflow-hidden border border-border bg-neutral-100 dark:bg-card-hover shrink-0">
                          <Image
                            src={getMarketplaceImageUrl(match.image_url, getCommodityImage(match.product_name))}
                            alt={getCommodityAlt(match.product_name, match.quality_grade ?? undefined)}
                            fill
                            sizes="48px"
                            unoptimized={Boolean(match.image_url)}
                            className="object-cover"
                          />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-display font-bold text-base text-foreground">
                              {match.farmer_name}
                            </h4>
                            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-neutral-100 dark:bg-card-hover text-muted-foreground">
                              {t('market.table.supplier')}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {match.product_name} • {match.quality_grade ? `Grade ${match.quality_grade}` : t('market.quality_unprovided')} • {
                              match.distance === null
                                ? t('matching.distance_not_evaluated')
                                : `${Math.round(match.distance)} km`
                            }
                          </p>
                        </div>
                      </div>

                      <div className="text-right sm:text-right flex sm:flex-col items-baseline sm:items-end justify-between">
                        <span className="text-lg font-bold font-mono text-primary dark:text-[#8FBF2E]">
                          {match.match_score}/100
                        </span>
                        <span className="text-[10px] text-muted-foreground">{t('matching.match_score')}</span>
                      </div>
                    </div>

                    {/* Commercials Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/40 border border-border text-center sm:text-left">
                      <div>
                        <span className="text-[11px] text-muted-foreground block">{t('matching.allocated_vol')}</span>
                        <Input
                          type="number"
                          min={match.min_order_quantity}
                          max={match.available_quantity}
                          step="1"
                          value={match.allocated_quantity}
                          onChange={(event) => updateAllocation(
                            match.product_id,
                            event.target.value === '' ? 0 : Number(event.target.value),
                          )}
                          className="mt-1 h-9 text-sm font-mono"
                          aria-label={`${t('matching.allocated_vol')}: ${match.farmer_name}`}
                        />
                        <span className="block text-[10px] text-muted-foreground">
                          {t('matching.available_stock')}: {match.available_quantity} {match.unit} ·
                          {' '}{t('market.minimum_order')}: {match.min_order_quantity} {match.unit}
                        </span>
                      </div>
                      <div>
                        <span className="text-[11px] text-muted-foreground block">{t('matching.offered_price')}</span>
                        <span className="font-mono font-bold text-sm text-foreground">
                          ₹{match.price_per_unit.toFixed(2)} <span className="text-xs font-normal text-muted-foreground">/ {match.unit}</span>
                        </span>
                      </div>
                      <div>
                        <span className="text-[11px] text-muted-foreground block">{t('matching.allocated_subtotal')}</span>
                        <span className="font-mono font-bold text-sm text-primary dark:text-[#8FBF2E]">
                          ₹{lotSubtotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="flex items-end">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="w-full text-xs"
                          onClick={() => removeAllocation(match.product_id)}
                        >
                          {t('matching.remove_supplier')}
                        </Button>
                      </div>
                    </div>

                    {/* Real Six-Factor Score Breakdown Chips from API */}
                    <div className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                        {t('matching.eval_section_title')} (Real Engine Output):
                      </span>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center text-xs font-mono">
                        <div className="p-1.5 rounded bg-neutral-100 dark:bg-card-hover border border-border">
                          <span className="block text-[9px] text-muted-foreground uppercase">Qty</span>
                          <span className="font-bold text-foreground">{match.score_breakdown.quantity_match}/20</span>
                        </div>
                        <div className="p-1.5 rounded bg-neutral-100 dark:bg-card-hover border border-border">
                          <span className="block text-[9px] text-muted-foreground uppercase">Price</span>
                          <span className="font-bold text-foreground">{match.score_breakdown.price_competitiveness}/20</span>
                        </div>
                        <div className="p-1.5 rounded bg-neutral-100 dark:bg-card-hover border border-border">
                          <span className="block text-[9px] text-muted-foreground uppercase">Dist</span>
                          <span className="font-bold text-foreground">{match.score_breakdown.proximity}/20</span>
                        </div>
                        <div className="p-1.5 rounded bg-neutral-100 dark:bg-card-hover border border-border">
                          <span className="block text-[9px] text-muted-foreground uppercase">Qual</span>
                          <span className="font-bold text-foreground">{match.score_breakdown.quality_match}/15</span>
                        </div>
                        <div className="p-1.5 rounded bg-neutral-100 dark:bg-card-hover border border-border">
                          <span className="block text-[9px] text-muted-foreground uppercase">Avail</span>
                          <span className="font-bold text-foreground">{match.score_breakdown.availability}/15</span>
                        </div>
                        <div className="p-1.5 rounded bg-neutral-100 dark:bg-card-hover border border-border">
                          <span className="block text-[9px] text-muted-foreground uppercase">Rel</span>
                          <span className="font-bold text-foreground">{match.score_breakdown.farmer_reliability}/10</span>
                        </div>
                      </div>
                          <div className="flex flex-wrap gap-2 text-[11px]">
                            <Badge variant={match.quality_assessment_available ? 'success' : 'outline'} size="sm">
                              {match.quality_assessment_available
                                ? t('matching.quality_evidence_available')
                                : t('matching.quality_evidence_unavailable')}
                            </Badge>
                            <Badge variant="outline" size="sm">
                              {match.distance === null
                                ? t('matching.distance_not_evaluated')
                                : t('matching.distance_haversine')}
                            </Badge>
                          </div>
                    </div>

                    {/* Decision Rationale */}
                    <div className="p-3 rounded-lg bg-neutral-50 dark:bg-card-bg/60 border border-border text-xs flex items-start gap-2">
                      <Sparkles className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                      <p className="text-foreground leading-relaxed">
                        <strong className="font-semibold text-primary dark:text-[#8FBF2E]">{t('matching.selected_because')}: </strong>
                        {match.match_reasons && match.match_reasons.length > 0 
                          ? match.match_reasons.join('; ')
                          : isFirst 
                            ? `Selected as primary high-volume allocation fulfilling ${sharePercent}% of total requisition volume.`
                            : `Selected to fulfill remaining deficit balance (${sharePercent}% volume share) at competitive price.`}
                      </p>
                    </div>
                  </MotionCard>
                  </StaggerItem>
                )
              })}
            </StaggerContainer>

            {/* 6. Candidate / Benchmarked Alternative Suppliers Card */}
            {reserveMatches.length > 0 && (
              <Reveal delay={0.2}>
              <Card className="border border-border bg-card-bg shadow-sm">
                <CardContent className="p-5 space-y-3">
                  <div className="flex items-center justify-between border-b border-border pb-3">
                    <div>
                      <h4 className="font-display font-bold text-sm text-foreground">
                        {t('matching.reserve_title')} ({reserveMatches.length})
                      </h4>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {t('matching.reserve_desc')}
                      </p>
                    </div>
                    <Badge variant="outline" size="sm">
                      {t('matching.reserve_badge')}
                    </Badge>
                  </div>

                  <div className="space-y-3">
                    {reserveMatches.map((match) => (
                      <div
                        key={match.product_id}
                        className="p-3.5 rounded-lg border border-border bg-neutral-50/50 dark:bg-card-bg/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-foreground text-sm font-display">{match.farmer_name}</span>
                            <span className="text-xs px-2 py-0.5 rounded font-mono bg-neutral-100 dark:bg-card-hover text-foreground">
                              {match.available_quantity} {match.unit}
                            </span>
                            <span className="text-xs font-mono font-bold text-primary dark:text-[#8FBF2E]">
                              ₹{match.price_per_unit}/{match.unit}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {match.quality_grade ? `Grade ${match.quality_grade}` : t('market.quality_unprovided')}
                            {' • '}
                            {match.distance === null
                              ? t('matching.distance_not_evaluated')
                              : `${Math.round(match.distance)} km`}
                            {' • '}
                            {match.farmer_rating === null
                              ? t('matching.rating_unavailable')
                              : `${match.farmer_rating}/5`}
                          </p>
                          <p className="text-[11px] text-muted-foreground italic">
                            {t('matching.unallocated_reason')}
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="text-right">
                            <span className="font-mono font-bold text-sm text-muted-foreground block">
                              {match.match_score}/100
                            </span>
                            <span className="text-[10px] text-muted-foreground">{t('matching.match_score')}</span>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-xs"
                            onClick={() => addAllocation(match)}
                          >
                            {t('matching.add_supplier')}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
              </Reveal>
            )}
          </div>
        </div>
      )}

      {/* 7. Bottom Operational Governance Footer */}
      <div className="mt-8 border-t border-border pt-5 pb-8 flex flex-col md:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span className="font-medium text-foreground">{t('matching.footer_notice')}</span>
          <span>•</span>
          <span className="font-mono">
            {criteria.buyer_location
              ? `Estimated distances use the selected delivery coordinates (${criteria.buyer_location.lat}, ${criteria.buyer_location.lng}).`
              : t('matching.delivery_location_missing')}
          </span>
        </div>
        <div className="flex items-center gap-4">
          <span className="font-mono text-[11px]">
            Execution: {new Date().toISOString().replace('T', ' ').substring(0, 19)} UTC
          </span>
          <button
            onClick={() => setShowManifestModal(true)}
            className="underline hover:text-foreground transition-colors font-medium cursor-pointer"
          >
            {t('matching.manifest_title')}
          </button>
        </div>
      </div>

      {/* Manifest Modal */}
      {showManifestModal && result && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card-bg border border-border rounded-xl shadow-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-4 border-b border-border">
              <div className="flex items-center gap-2">
                <FileJson className="w-5 h-5 text-primary" />
                <h3 className="font-display font-bold text-base text-foreground">
                  {t('matching.manifest_title')}
                </h3>
              </div>
              <button
                onClick={() => setShowManifestModal(false)}
                className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-card-hover text-muted-foreground"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 bg-neutral-950 text-neutral-100 text-xs font-mono rounded-b-xl">
              <pre className="whitespace-pre-wrap">{JSON.stringify(result, null, 2)}</pre>
            </div>

            <div className="p-3 border-t border-border flex items-center justify-between bg-card-bg">
              <span className="text-xs text-muted-foreground font-mono">
                {result.matches.length} lots evaluated • {result.optimal_combination.length} allocated
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleCopyManifest}
                  className="text-xs"
                >
                  {copiedManifest ? (
                    <>
                      <CheckCheck className="w-3.5 h-3.5 mr-1 text-emerald-500" />
                      {t('matching.copied')}
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 mr-1" />
                      {t('matching.btn_copy_json')}
                    </>
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setShowManifestModal(false)}
                  className="text-xs"
                >
                  {t('matching.btn_close')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
