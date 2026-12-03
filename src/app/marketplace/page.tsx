'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Card, CardTitle, Button, Badge, Alert } from '@/components/ui'
import { MatchingSearch } from '@/components/marketplace/matching-search'
import { useLanguage } from '@/contexts/LanguageContext'
import { getCommodityImage, getCommodityAlt } from '@/lib/commodities'
import { useAuth } from '@/hooks/useAuth'
import {
  canOrderQuantity,
  filterMarketplaceProducts,
  getMarketplaceImageUrl,
  getMarketplaceStats,
  getProductAvailability,
  getProductCategory,
  parseMarketplaceProducts,
  type MarketplaceProduct,
} from '@/lib/marketplace/catalog'
import type { ProductQualityAssessment } from '@/types/quality'
import { 
  Filter, 
  LayoutGrid, 
  List, 
  Sparkles, 
  Scale, 
  Search, 
  X, 
  Package, 
  Star,
  MapPin,
  Calendar,
  RotateCcw,
  RefreshCw
} from 'lucide-react'
import { Reveal, StaggerContainer, StaggerItem } from '@/components/motion'

function AvailabilityBadge({ product }: { product: MarketplaceProduct }) {
  const { t } = useLanguage()
  const status = getProductAvailability(product)
  const isLowStock = status === 'available' && product.quantity < product.min_order_quantity * 2
  const labelKey = status === 'unavailable'
    ? 'market.status.unavailable'
    : status === 'depleted'
      ? 'market.status.out_of_stock'
      : status === 'below_minimum'
        ? 'market.status.below_minimum'
        : isLowStock
          ? 'market.status.low_stock'
          : 'market.status.in_stock'
  const style = status === 'unavailable' || status === 'depleted'
    ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-400 border-red-200 dark:border-red-900'
    : status === 'below_minimum' || isLowStock
      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900'
      : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'

  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${style}`}>
      {t(labelKey)}
    </span>
  )
}

function QualityAssessmentDisclosure({ assessment }: { assessment: ProductQualityAssessment | null }) {
  if (!assessment) return null
  return (
    <details className="mt-2 text-[10px] text-muted-foreground">
      <summary className="cursor-pointer font-semibold text-primary">Stored AI detections · advisory</summary>
      <div className="mt-2 space-y-1 rounded-md border border-border p-2">
        <p>
          {assessment.detected_count} detected · {assessment.fresh_count} fresh · {assessment.defective_count} defective
          {' · '}
          {assessment.visible_freshness_percentage === null
            ? 'Freshness not calculated'
            : `${assessment.visible_freshness_percentage}% visible freshness`}
        </p>
        <p>Model {assessment.model_version} · {new Date(assessment.assessed_at).toLocaleDateString()}</p>
        <p>Visual estimate only; no independent-validation status is stored here. This is not food-safety certification or the farmer-declared grade.</p>
        {assessment.detections.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4">
            {assessment.detections.map((detection, index) => (
              <li key={`${detection.class_id}-${index}`}>
                {detection.vegetable} · {detection.condition} · {(detection.confidence * 100).toFixed(1)}%
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}

function OrderControls({
  product,
  quantity,
  onQuantityChange,
  onOrder,
  user,
  authLoading,
  inventoryLoading,
  inventoryError,
  isOrdering,
  anotherOrderPending,
  fullWidth = false,
}: {
  product: MarketplaceProduct
  quantity: string
  onQuantityChange: (value: string) => void
  onOrder: () => void
  user: { role: string; is_verified: boolean } | null
  authLoading: boolean
  inventoryLoading: boolean
  inventoryError: boolean
  isOrdering: boolean
  anotherOrderPending: boolean
  fullWidth?: boolean
}) {
  const { t } = useLanguage()
  const availability = getProductAvailability(product)
  const quantityIsValid = canOrderQuantity(product, Number(quantity))
  const isVerifiedBuyer = user?.role === 'buyer' && user.is_verified
  const disabled = inventoryLoading || inventoryError || authLoading || (user !== null && !isVerifiedBuyer) || !quantityIsValid || isOrdering || anotherOrderPending
  const buttonLabel = authLoading
    ? t('market.auth_checking')
    : !user
      ? t('market.signin_to_order')
      : user.role !== 'buyer'
        ? t('market.buyer_only')
        : !user.is_verified
          ? t('market.verification_required')
          : availability === 'depleted'
            ? t('market.btn.depleted')
            : availability === 'unavailable'
              ? t('market.status.unavailable')
              : availability === 'below_minimum'
                ? t('market.status.below_minimum')
                : !quantityIsValid
                  ? t('market.invalid_order_quantity')
                  : t('market.btn.procure')

  return (
    <div className={fullWidth ? 'grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2' : 'flex items-end justify-end gap-2'}>
      <label className="block min-w-0 text-[10px] text-neutral-500">
        <span className="mb-1 block">{t('market.order_quantity')} ({product.unit})</span>
        <input
          type="number"
          min={product.min_order_quantity}
          max={product.quantity}
          step={1}
          value={quantity}
          onChange={event => onQuantityChange(event.target.value)}
          aria-label={`${t('market.order_quantity')} ${product.name}`}
          aria-invalid={!quantityIsValid}
          aria-describedby={quantityIsValid
            ? `${product.id}-quantity-help`
            : `${product.id}-quantity-help ${product.id}-quantity-error`}
          className="w-full min-w-[5rem] rounded-custom border border-border bg-background px-2 py-1.5 font-mono text-xs text-foreground"
        />
        <span id={`${product.id}-quantity-help`} className="mt-1 block text-[9px] text-muted-foreground">
          Min {product.min_order_quantity} · Available {product.quantity}
        </span>
        {!quantityIsValid && (
          <span id={`${product.id}-quantity-error`} className="mt-1 block text-[10px] font-medium text-danger" aria-live="polite">
            {t('market.invalid_order_quantity')}
          </span>
        )}
      </label>
      <Button
        variant={disabled ? 'outline' : 'primary'}
        size="sm"
        className={fullWidth ? 'text-xs font-semibold h-9' : 'text-xs font-semibold h-8'}
        onClick={onOrder}
        disabled={disabled}
      >
        {isOrdering ? t('market.order_submitting') : buttonLabel}
      </Button>
    </div>
  )
}

export default function MarketplacePage() {
  const { t } = useLanguage()
  const { user, loading: authLoading } = useAuth()
  const router = useRouter()
  
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [selectedCommodity, setSelectedCommodity] = useState('all')
  const [selectedSupplier, setSelectedSupplier] = useState('all')
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'available' | 'depleted' | 'unavailable'>('all')
  const [minQuantity, setMinQuantity] = useState('')
  const [maxPrice, setMaxPrice] = useState('')
  const [qualityGrade, setQualityGrade] = useState('all')
  const [sortBy, setSortBy] = useState('default')
  const [showFilters, setShowFilters] = useState(false)
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid')
  
  const [showMatching, setShowMatching] = useState(false)
  const [isInventoryLoading, setIsInventoryLoading] = useState(true)
  const [inventoryError, setInventoryError] = useState(false)
  const [orderingProductId, setOrderingProductId] = useState<string | null>(null)
  const [inventory, setInventory] = useState<MarketplaceProduct[]>([])
  const [orderQuantities, setOrderQuantities] = useState<Record<string, string>>({})
  const [orderError, setOrderError] = useState('')
  const [orderSuccess, setOrderSuccess] = useState('')
  const orderSubmission = useRef(false)
  const handledPurchaseIntent = useRef<string | null>(null)
  const isVerifiedBuyer = !authLoading && user?.role === 'buyer' && user.is_verified

  const fetchInventory = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/inventory', { signal })
      if (!response.ok) {
        throw new Error(`Inventory request failed with status ${response.status}.`)
      }

      const data: unknown = await response.json()
      setInventory(parseMarketplaceProducts(data))
      setInventoryError(false)
    } catch (error) {
      if (signal?.aborted) return
      setInventory([])
      setInventoryError(true)
      console.error('Error fetching live inventory:', {
        message: error instanceof Error ? error.message : 'Unknown inventory retrieval error',
      })
    } finally {
      if (!signal?.aborted) {
        setIsInventoryLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const loadInventory = async () => {
      await fetchInventory(controller.signal)
    }
    void loadInventory()
    return () => {
      controller.abort()
    }
  }, [fetchInventory])

  const restorePurchaseIntent = useCallback(() => {
    if (isInventoryLoading || authLoading) return

    const url = new URL(window.location.href)
    const productId = url.searchParams.get('purchase')
    const requestedQuantity = url.searchParams.get('quantity')
    if (productId === null && requestedQuantity === null) return

    const intentKey = `${productId ?? ''}:${requestedQuantity ?? ''}`
    if (handledPurchaseIntent.current === intentKey) return
    handledPurchaseIntent.current = intentKey

    if (inventoryError) {
      setOrderError(t('market.inventory_unavailable_order'))
      return
    }
    if (user && user.role !== 'buyer') {
      setOrderError(t('market.order_requires_verified_buyer'))
      return
    }

    const product = inventory.find(candidate => candidate.id === productId)
    const quantity = Number(requestedQuantity)
    if (!product || !Number.isSafeInteger(quantity) || !canOrderQuantity(product, quantity)) {
      setOrderError(t('market.invalid_order_quantity'))
      return
    }

    setOrderQuantities(current => ({ ...current, [product.id]: String(quantity) }))
  }, [authLoading, inventory, inventoryError, isInventoryLoading, t, user])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) restorePurchaseIntent()
    })
    return () => {
      active = false
    }
  }, [restorePurchaseIntent])

  const commodityList = useMemo(() => {
    return ['all', ...Array.from(new Set(inventory.map(product => product.name))).sort()]
  }, [inventory])

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: inventory.length }
    inventory.forEach(product => {
      const category = getProductCategory(product)
      counts[category] = (counts[category] || 0) + 1
    })
    return counts
  }, [inventory])

  const categoryList = useMemo(
    () => ['all', ...Array.from(new Set(inventory.map(getProductCategory))).sort()],
    [inventory]
  )

  const supplierList = useMemo(() => {
    const namesById = new Map<string, string>()
    inventory.forEach(product => {
      if (product.supplier?.name) namesById.set(product.farmer_id, product.supplier.name)
    })
    return Array.from(namesById.entries()).map(([id, name]) => ({ id, name }))
  }, [inventory])

  const filteredAndSortedProducts = useMemo(() => {
    return filterMarketplaceProducts(inventory, {
      query: searchTerm,
      category: selectedCategory,
      commodity: selectedCommodity,
      supplierId: selectedSupplier,
      availability: availabilityFilter,
      minimumQuantity: minQuantity ? Number(minQuantity) : null,
      maximumPrice: maxPrice ? Number(maxPrice) : null,
      qualityGrade,
      sortBy: sortBy === 'qty_desc' ? 'quantity_desc' : sortBy as 'default' | 'price_asc' | 'price_desc',
    })
  }, [searchTerm, selectedCategory, selectedCommodity, selectedSupplier, availabilityFilter, minQuantity, maxPrice, qualityGrade, sortBy, inventory])

  const marketplaceStats = useMemo(() => getMarketplaceStats(inventory), [inventory])
  const availableProducts = useMemo(
    () => {
      const options = new Map<string, { name: string; unit: string }>()
      inventory
        .filter(product => product.is_available && product.quantity > 0)
        .forEach(product => options.set(`${product.name}\u0000${product.unit}`, { name: product.name, unit: product.unit }))
      return Array.from(options.values()).sort((a, b) => a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit))
    },
    [inventory]
  )

  const activeFiltersCount = useMemo(() => {
    let count = 0
    if (selectedCategory !== 'all') count++
    if (selectedCommodity !== 'all') count++
    if (selectedSupplier !== 'all') count++
    if (availabilityFilter !== 'all') count++
    if (minQuantity) count++
    if (maxPrice) count++
    if (qualityGrade !== 'all') count++
    if (searchTerm) count++
    return count
  }, [selectedCategory, selectedCommodity, selectedSupplier, availabilityFilter, minQuantity, maxPrice, qualityGrade, searchTerm])

  const handleResetFilters = () => {
    setSearchTerm('')
    setSelectedCategory('all')
    setSelectedCommodity('all')
    setSelectedSupplier('all')
    setAvailabilityFilter('all')
    setMinQuantity('')
    setMaxPrice('')
    setQualityGrade('all')
    setSortBy('default')
  }

  const quantityForOrder = (product: MarketplaceProduct) => {
    const selectedQuantity = orderQuantities[product.id]
    return selectedQuantity ?? String(product.min_order_quantity)
  }

  const handleOrder = async (product: MarketplaceProduct) => {
    if (!user) {
      const quantity = Number(quantityForOrder(product))
      if (!canOrderQuantity(product, quantity)) {
        setOrderError(t('market.invalid_order_quantity'))
        return
      }
      const purchasePath = `/marketplace?purchase=${encodeURIComponent(product.id)}&quantity=${quantity}`
      router.push(`/login?next=${encodeURIComponent(purchasePath)}`)
      return
    }
    if (user.role !== 'buyer' || !user.is_verified) {
      setOrderError(t('market.order_requires_verified_buyer'))
      return
    }
    if (orderSubmission.current) return
    orderSubmission.current = true
    try {
      setOrderError('')
      setOrderSuccess('')
      setOrderingProductId(product.id)

      if (inventoryError || isInventoryLoading) {
        setOrderError(t('market.inventory_unavailable_order'))
        return
      }
      if (!isVerifiedBuyer) {
        setOrderError(t('market.order_requires_verified_buyer'))
        return
      }
      const orderQuantity = Number(quantityForOrder(product))
      if (!canOrderQuantity(product, orderQuantity)) {
        setOrderError(t('market.invalid_order_quantity'))
        return
      }

      const response = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{
            product_id: product.id,
            quantity: orderQuantity,
          }],
          notes: 'Marketplace procurement order',
          idempotency_key: `marketplace-${crypto.randomUUID()}`,
        }),
      })

      if (response.ok) {
        const order = await response.json()
        setOrderSuccess(`${t('market.toast.success')} ${order.order_reference || 'Order reference unavailable'} (${orderQuantity} ${product.unit} @ ₹${product.price_per_unit}/${product.unit})`)
        setIsInventoryLoading(true)
        setInventoryError(false)
        await fetchInventory()
      } else {
        const errData: unknown = await response.json().catch(() => null)
        const message = typeof errData === 'object' && errData !== null && 'error' in errData && typeof errData.error === 'string'
          ? errData.error
          : t('market.toast.out_of_stock')
        setOrderError(message)
      }
    } catch (err) {
      console.error('Marketplace order request failed:', {
        message: err instanceof Error ? err.message : 'Unknown order request error',
      })
      setOrderError(t('market.toast.out_of_stock'))
    } finally {
      orderSubmission.current = false
      setOrderingProductId(null)
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground pb-24 transition-colors duration-200">
      <div className="w-full max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-7">
        
        {/* PROCUREMENT HEADER */}
        <Reveal>
          <header className="space-y-4 pb-6 border-b border-border">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1.5 max-w-3xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-forest-900/10 dark:bg-emerald-950/70 border border-forest-900/20 dark:border-emerald-800 text-xs font-semibold text-forest-900 dark:text-[#8FBF2E]">
                <Scale className="w-3.5 h-3.5" />
                <span>{t('market.badge')}</span>
              </div>
              <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold font-display tracking-tight text-foreground">
                {t('market.title')}
              </h1>
              <p className="text-xs sm:text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                {t('market.subtitle')}
              </p>
            </div>

            {/* View Mode & Mode Switcher */}
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <div className="inline-flex bg-neutral-100 dark:bg-card-bg rounded-custom p-1 border border-border text-xs">
                <button
                  onClick={() => setShowMatching(false)}
                  className={`px-3.5 py-2 rounded-custom font-semibold transition-all ${
                    !showMatching 
                      ? 'bg-card-bg text-foreground shadow-xs' 
                      : 'text-neutral-500 hover:text-foreground'
                  }`}
                >
                  {t('market.tab.catalog')} ({filteredAndSortedProducts.length})
                </button>
                <button
                  onClick={() => setShowMatching(true)}
                  className={`px-3.5 py-2 rounded-custom font-semibold transition-all flex items-center gap-1.5 ${
                    showMatching 
                      ? 'bg-card-bg text-forest-900 dark:text-[#8FBF2E] shadow-xs' 
                      : 'text-neutral-500 hover:text-foreground'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {t('market.tab.matcher')}
                </button>
              </div>
            </div>
          </div>

          {/* CATEGORY TAXONOMY PILLS (Centralized Taxonomy) */}
          {!showMatching && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-2 no-scrollbar">
              {categoryList.map((category) => {
                const isActive = selectedCategory === category
                const count = categoryCounts[category] || 0
                return (
                  <button
                    key={category}
                    onClick={() => {
                      setSelectedCategory(category)
                      setSelectedCommodity('all')
                    }}
                    className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-custom text-xs font-semibold whitespace-nowrap transition-all duration-150 ${
                      isActive
                        ? 'bg-forest-900 text-white dark:bg-[#1B3826] dark:text-[#8FBF2E] dark:border dark:border-[#8FBF2E]/40 shadow-xs'
                        : 'bg-card-bg border border-border text-neutral-600 dark:text-neutral-800 hover:border-forest-900/40 hover:text-foreground'
                    }`}
                  >
                    <span>{category === 'all' ? t('market.filter.all') : category}</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                      isActive 
                        ? 'bg-white/20 text-white dark:bg-[#8FBF2E]/20 dark:text-[#8FBF2E]' 
                        : 'bg-neutral-100 dark:bg-neutral-100 text-neutral-500'
                    }`}>
                      {count}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {!showMatching && !isInventoryLoading && !inventoryError && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div className="rounded-custom border border-border bg-card-bg px-4 py-3">
                <span className="block text-[10px] uppercase tracking-wider text-neutral-500 font-bold">
                  {t('market.stats.listings')}
                </span>
                <span className="font-mono font-bold text-lg text-foreground">{marketplaceStats.productCount}</span>
              </div>
              <div className="rounded-custom border border-border bg-card-bg px-4 py-3">
                <span className="block text-[10px] uppercase tracking-wider text-neutral-500 font-bold">
                  {t('market.stats.suppliers')}
                </span>
                <span className="font-mono font-bold text-lg text-foreground">{marketplaceStats.supplierCount}</span>
              </div>
              <div className="rounded-custom border border-border bg-card-bg px-4 py-3">
                <span className="block text-[10px] uppercase tracking-wider text-neutral-500 font-bold">
                  {t('market.stats.available_inventory')}
                </span>
                <span className="font-mono font-bold text-lg text-foreground">
                  {Object.entries(marketplaceStats.availableQuantityByUnit)
                    .map(([unit, quantity]) => `${quantity.toLocaleString()} ${unit}`)
                    .join(' · ') || t('market.stats.no_available_stock')}
                </span>
              </div>
            </div>
          )}
        </header>
        </Reveal>

        {/* MULTI-SUPPLIER MATCHER OVERLAY */}
        {showMatching && (
          <div className="pt-2">
            <MatchingSearch
              availableProducts={availableProducts}
              inventoryLoading={isInventoryLoading}
              inventoryError={inventoryError}
              isAuthenticatedBuyer={user?.role === 'buyer'}
              onOrderPlacement={() => {
                setIsInventoryLoading(true)
                setInventoryError(false)
                void fetchInventory()
              }}
              showFullResults={true}
            />
          </div>
        )}

        {/* MAIN CATALOG INTERFACE */}
        {!showMatching && (
          <div className="space-y-5">

            {/* PROCUREMENT CONTROLS TOOLBAR */}
            <Reveal delay={0.08}>
            <div className="p-3.5 bg-card-bg rounded-custom border border-border shadow-xs flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
              
              {/* Search Bar */}
              <div className="relative flex-1 min-w-[260px]">
                <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder={t('market.search.placeholder')}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 rounded-custom border border-border bg-background text-foreground text-xs placeholder:text-neutral-400 focus:outline-hidden focus:ring-1 focus:ring-forest-900 dark:focus:ring-[#8FBF2E]"
                />
                {searchTerm && (
                  <button
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-neutral-400 hover:text-foreground"
                    title="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Toolbar Actions & Secondary Selectors */}
              <div className="flex flex-wrap items-center gap-2.5 justify-between lg:justify-end">
                
                {/* Mobile/Toggle Filter Button */}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowFilters(!showFilters)}
                  className="text-xs h-9 font-medium"
                >
                  <Filter className="w-3.5 h-3.5 mr-1.5" />
                  {showFilters ? t('market.btn.close_filters') : t('market.btn.filter_options')}
                  {activeFiltersCount > 0 && (
                    <span className="ml-1.5 w-4 h-4 rounded-full bg-forest-900 text-white dark:bg-[#8FBF2E] dark:text-neutral-900 text-[10px] font-bold flex items-center justify-center">
                      {activeFiltersCount}
                    </span>
                  )}
                </Button>

                {/* Quality Grade Selector */}
                <select
                  value={qualityGrade}
                  onChange={(e) => setQualityGrade(e.target.value)}
                  className="px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs font-medium focus:outline-hidden focus:ring-1 focus:ring-forest-900 dark:focus:ring-[#8FBF2E]"
                >
                  <option value="all">{t('market.filter.all_grades')}</option>
                  <option value="A">{t('market.filter.grade_a')}</option>
                  <option value="B">{t('market.filter.grade_b')}</option>
                  <option value="C">{t('market.filter.grade_c')}</option>
                </select>

                <select
                  value={availabilityFilter}
                  onChange={(e) => setAvailabilityFilter(e.target.value as typeof availabilityFilter)}
                  aria-label={t('market.filter.availability')}
                  className="px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs font-medium focus:outline-hidden focus:ring-1 focus:ring-forest-900 dark:focus:ring-[#8FBF2E]"
                >
                  <option value="all">{t('market.filter.all_availability')}</option>
                  <option value="available">{t('market.status.in_stock')}</option>
                  <option value="depleted">{t('market.status.out_of_stock')}</option>
                  <option value="unavailable">{t('market.status.unavailable')}</option>
                </select>

                {/* Sort Selector */}
                <div className="flex items-center gap-1.5">
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    className="px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs font-medium focus:outline-hidden focus:ring-1 focus:ring-forest-900 dark:focus:ring-[#8FBF2E]"
                  >
                    <option value="default">{t('market.sort.relevance')}</option>
                    <option value="price_asc">{t('market.sort.price_asc')}</option>
                    <option value="price_desc">{t('market.sort.price_desc')}</option>
                    <option value="qty_desc">{t('market.sort.qty_desc')}</option>
                  </select>
                </div>

                {/* View Mode Toggle */}
                <div className="inline-flex border border-border rounded-custom p-0.5 bg-neutral-100 dark:bg-card-bg">
                  <button
                    onClick={() => setViewMode('grid')}
                    className={`p-1.5 rounded-custom transition-all ${
                      viewMode === 'grid' 
                        ? 'bg-card-bg text-foreground shadow-xs' 
                        : 'text-neutral-400 hover:text-foreground'
                    }`}
                    title={t('market.view.grid')}
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setViewMode('table')}
                    className={`p-1.5 rounded-custom transition-all ${
                      viewMode === 'table' 
                        ? 'bg-card-bg text-foreground shadow-xs' 
                        : 'text-neutral-400 hover:text-foreground'
                    }`}
                    title={t('market.view.table')}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
            </Reveal>

            {/* COLLAPSIBLE DETAILED FILTERS DRAWER / ROW */}
            {showFilters && (
              <div className="p-4 bg-card-bg rounded-custom border border-border shadow-xs animate-in fade-in duration-200">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                  
                  {/* Specific Produce Dropdown */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 mb-1.5">
                      {t('market.filter.commodity')}
                    </label>
                    <select
                      value={selectedCommodity}
                      onChange={(e) => setSelectedCommodity(e.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs focus:ring-1 focus:ring-forest-900"
                    >
                      {commodityList.map((comm) => (
                        <option key={comm} value={comm}>
                          {comm === 'all' ? t('market.filter.all') : comm}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 mb-1.5">
                      {t('market.filter.supplier')}
                    </label>
                    <select
                      value={selectedSupplier}
                      onChange={(e) => setSelectedSupplier(e.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs focus:ring-1 focus:ring-forest-900"
                    >
                      <option value="all">{t('market.filter.all_suppliers')}</option>
                      {supplierList.map(supplier => (
                        <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 mb-1.5">
                      {t('market.filter.availability')}
                    </label>
                    <select
                      value={availabilityFilter}
                      onChange={(e) => setAvailabilityFilter(e.target.value as typeof availabilityFilter)}
                      className="w-full px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs focus:ring-1 focus:ring-forest-900"
                    >
                      <option value="all">{t('market.filter.all_availability')}</option>
                      <option value="available">{t('market.status.in_stock')}</option>
                      <option value="depleted">{t('market.status.out_of_stock')}</option>
                      <option value="unavailable">{t('market.status.unavailable')}</option>
                    </select>
                  </div>

                  {/* Max Price */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 mb-1.5">
                      {t('market.filter.max_price')}
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 font-mono">₹</span>
                      <input
                        type="number"
                        placeholder="e.g. 30"
                        value={maxPrice}
                        onChange={(e) => setMaxPrice(e.target.value)}
                        className="w-full pl-7 pr-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs font-mono"
                      />
                    </div>
                  </div>

                  {/* Min Quantity */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 mb-1.5">
                      {t('market.filter.min_qty')}
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        placeholder="e.g. 500"
                        value={minQuantity}
                        onChange={(e) => setMinQuantity(e.target.value)}
                        className="w-full px-3 py-2 border border-border rounded-custom bg-background text-foreground text-xs font-mono"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 font-mono text-[11px]">kg</span>
                    </div>
                  </div>

                  {/* Reset Action */}
                  <div className="flex items-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleResetFilters}
                      className="w-full text-xs h-9"
                    >
                      <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                      {t('market.btn.reset')}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* ACTIVE FILTERS CHIP BAR */}
            {activeFiltersCount > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs py-1">
                <span className="text-neutral-500 font-semibold text-[11px] uppercase tracking-wider">
                  Active Filters:
                </span>
                
                {selectedCategory !== 'all' && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border">
                    <span>{selectedCategory}</span>
                    <button onClick={() => setSelectedCategory('all')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {selectedCommodity !== 'all' && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border">
                    <span>{selectedCommodity}</span>
                    <button onClick={() => setSelectedCommodity('all')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {selectedSupplier !== 'all' && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border">
                    <span>{supplierList.find(supplier => supplier.id === selectedSupplier)?.name ?? t('market.supplier_unavailable')}</span>
                    <button onClick={() => setSelectedSupplier('all')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {availabilityFilter !== 'all' && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border">
                    <span>{t(`market.status.${availabilityFilter === 'available' ? 'in_stock' : availabilityFilter === 'depleted' ? 'out_of_stock' : 'unavailable'}`)}</span>
                    <button onClick={() => setAvailabilityFilter('all')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {qualityGrade !== 'all' && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border font-mono">
                    <span>Grade {qualityGrade}</span>
                    <button onClick={() => setQualityGrade('all')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {maxPrice && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border font-mono">
                    <span>≤ ₹{maxPrice}/kg</span>
                    <button onClick={() => setMaxPrice('')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {minQuantity && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border font-mono">
                    <span>≥ {minQuantity} kg</span>
                    <button onClick={() => setMinQuantity('')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                {searchTerm && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-neutral-100 dark:bg-neutral-100 text-foreground border border-border">
                    <span>&quot;{searchTerm}&quot;</span>
                    <button onClick={() => setSearchTerm('')} className="hover:text-red-500">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}

                <button
                  onClick={handleResetFilters}
                  className="text-xs text-forest-900 dark:text-[#8FBF2E] underline font-medium hover:opacity-80 ml-1"
                >
                  {t('market.btn.reset')}
                </button>
              </div>
            )}

            {/* FEEDBACK ALERTS */}
            {orderError && (
              <Alert type="error" onClose={() => setOrderError('')}>
                {orderError}
              </Alert>
            )}
            {orderSuccess && (
              <Alert type="success" onClose={() => setOrderSuccess('')}>
                <div className="flex items-center justify-between gap-4 w-full">
                  <span>{orderSuccess}</span>
                  <Link href="/buyer/orders" className="underline font-bold hover:opacity-80 whitespace-nowrap">
                    View in Orders →
                  </Link>
                </div>
              </Alert>
            )}

            {/* PRODUCT CATALOG DISPLAY AREA */}
            {isInventoryLoading ? (
              /* High-End Skeleton State */
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-5">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((idx) => (
                  <div key={idx} className="border border-border rounded-custom bg-card-bg p-4 space-y-4 animate-pulse">
                    <div className="aspect-[16/10] bg-neutral-200 dark:bg-neutral-100 rounded-custom" />
                    <div className="h-5 bg-neutral-200 dark:bg-neutral-100 rounded-sm w-3/4" />
                    <div className="h-3.5 bg-neutral-200 dark:bg-neutral-100 rounded-sm w-1/2" />
                    <div className="grid grid-cols-2 gap-3 pt-2">
                      <div className="h-12 bg-neutral-200 dark:bg-neutral-100 rounded-custom" />
                      <div className="h-12 bg-neutral-200 dark:bg-neutral-100 rounded-custom" />
                    </div>
                    <div className="h-10 bg-neutral-200 dark:bg-neutral-100 rounded-custom mt-2" />
                  </div>
                ))}
              </div>
            ) : inventoryError ? (
              <Alert type="error">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
                  <span>{t('market.inventory_unavailable')}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setIsInventoryLoading(true)
                      setInventoryError(false)
                      void fetchInventory()
                    }}
                  >
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                    {t('market.retry_inventory')}
                  </Button>
                </div>
              </Alert>
            ) : filteredAndSortedProducts.length === 0 ? (
              /* Informative Empty State */
              <div className="text-center py-20 px-4 bg-card-bg rounded-custom border border-border shadow-xs space-y-4 max-w-lg mx-auto my-6">
                <div className="w-12 h-12 rounded-full bg-neutral-100 dark:bg-neutral-100 text-neutral-400 mx-auto flex items-center justify-center">
                  <Package className="w-6 h-6" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-bold font-display text-foreground">
                    {t('market.empty.title')}
                  </h3>
                  <p className="text-xs text-neutral-500 max-w-sm mx-auto">
                    {t('market.empty.desc')}
                  </p>
                </div>
                <Button 
                  variant="primary" 
                  size="sm" 
                  className="text-xs font-semibold"
                  onClick={handleResetFilters}
                >
                  <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                  {t('market.btn.reset')}
                </Button>
              </div>
            ) : viewMode === 'table' ? (
              /* HIGH-DENSITY B2B PROCUREMENT TABLE VIEW (Desktop >= 640px, Stacked Cards < 640px) */
              <div className="border border-border rounded-custom bg-card-bg overflow-hidden shadow-xs">
                {/* Desktop Table View */}
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-neutral-100/80 dark:bg-card-bg border-b border-border text-neutral-600 dark:text-neutral-400 uppercase tracking-wider font-bold text-[10px]">
                        <th className="py-3 px-4">{t('market.table.commodity')}</th>
                        <th className="py-3 px-4">{t('market.table.category')}</th>
                        <th className="py-3 px-4">{t('market.table.supplier')}</th>
                        <th className="py-3 px-4">{t('market.table.origin')}</th>
                        <th className="py-3 px-4 font-mono">{t('market.table.volume')}</th>
                        <th className="py-3 px-4 font-mono">{t('market.table.price')}</th>
                        <th className="py-3 px-4">{t('market.table.grade')}</th>
                        <th className="py-3 px-4">{t('market.table.status')}</th>
                        <th className="py-3 px-4 text-right">{t('market.table.action')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredAndSortedProducts.map(product => {
                        const status = getProductAvailability(product)
                        const imageUrl = getMarketplaceImageUrl(product.image_url, getCommodityImage(product.name))

                        return (
                          <tr 
                            key={product.id}
                            className="hover:bg-neutral-50/70 dark:hover:bg-card-hover transition-colors"
                          >
                            {/* Commodity & Variety */}
                            <td className="py-3.5 px-4">
                              <div className="flex items-center gap-3">
                                <div className="relative w-10 h-10 rounded-custom overflow-hidden border border-border shrink-0 bg-neutral-100 dark:bg-neutral-100">
                                  <Image
                                    src={imageUrl}
                                    alt={getCommodityAlt(product.name, product.variety ?? undefined)}
                                    fill
                                    sizes="40px"
                                    unoptimized={Boolean(product.image_url)}
                                    className="object-cover"
                                  />
                                </div>
                                <div>
                                  <strong className="text-foreground text-sm block font-semibold">
                                    {product.name}
                                  </strong>
                                  <span className="text-[11px] text-neutral-400 font-mono">
                                    {product.variety || t('market.not_provided')}
                                  </span>
                                </div>
                              </div>
                            </td>

                            {/* Category */}
                            <td className="py-3.5 px-4">
                              <Badge variant="default" size="sm">
                                {getProductCategory(product)}
                              </Badge>
                            </td>

                            {/* Supplier */}
                            <td className="py-3.5 px-4 font-medium text-foreground">
                              <div className="flex items-center gap-1.5">
                                <span>{product.supplier?.name ?? t('market.supplier_unavailable')}</span>
                                {product.supplier?.rating !== null && product.supplier?.rating !== undefined && (
                                  <span className="text-[10px] text-amber-600 dark:text-amber-400 font-mono">
                                    ★ {product.supplier.rating}
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* Origin */}
                            <td className="py-3.5 px-4 text-neutral-500">
                              <div className="flex items-center gap-1">
                                <MapPin className="w-3 h-3 text-neutral-400 shrink-0" />
                                <span>
                                  {product.supplier?.location_lat !== null && product.supplier?.location_lat !== undefined &&
                                  product.supplier.location_lng !== null && product.supplier.location_lng !== undefined
                                    ? t('market.supplier_location_available')
                                    : t('market.supplier_location_unavailable')}
                                </span>
                              </div>
                            </td>

                            {/* Available Stock */}
                            <td className="py-3.5 px-4">
                              <span className={`font-mono font-bold text-sm ${status === 'depleted' || status === 'unavailable' ? 'text-red-500' : 'text-foreground'}`}>
                                {product.quantity.toLocaleString()} {product.unit}
                              </span>
                            </td>

                            {/* Unit Price */}
                            <td className="py-3.5 px-4">
                              <span className="font-mono font-bold text-sm text-forest-900 dark:text-[#8FBF2E]">
                                ₹{product.price_per_unit}
                              </span>
                              <span className="text-[10px] text-neutral-400 font-mono">/{product.unit}</span>
                            </td>

                            {/* Quality Grade */}
                            <td className="py-3.5 px-4">
                              <Badge variant={product.quality_grade === 'A' ? 'success' : 'default'} size="sm">
                                {product.quality_grade ? `Grade ${product.quality_grade}` : t('market.quality_unprovided')}
                              </Badge>
                              <QualityAssessmentDisclosure assessment={product.quality_assessment} />
                            </td>

                            {/* Status Chip */}
                            <td className="py-3.5 px-4">
                              <AvailabilityBadge product={product} />
                            </td>

                            {/* Action Button */}
                            <td className="py-3.5 px-4 text-right">
                              <OrderControls
                                product={product}
                                quantity={quantityForOrder(product)}
                                onQuantityChange={value => setOrderQuantities(current => ({ ...current, [product.id]: value }))}
                                onOrder={() => void handleOrder(product)}
                                user={user}
                                authLoading={authLoading}
                                inventoryLoading={isInventoryLoading}
                                inventoryError={inventoryError}
                                isOrdering={orderingProductId === product.id}
                                anotherOrderPending={orderingProductId !== null && orderingProductId !== product.id}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Stacked Cards for Table Mode (< 640px) */}
                <div className="sm:hidden divide-y divide-border">
                  {filteredAndSortedProducts.map(product => {
                    const status = getProductAvailability(product)
                    const imageUrl = getMarketplaceImageUrl(product.image_url, getCommodityImage(product.name))

                    return (
                      <div key={`tab-mob-${product.id}`} className="p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-neutral-100 dark:bg-neutral-100 text-neutral-600 dark:text-neutral-800">
                            {getProductCategory(product)}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Badge variant={product.quality_grade === 'A' ? 'success' : 'default'} size="sm">
                              {product.quality_grade ? `Grade ${product.quality_grade}` : t('market.quality_unprovided')}
                            </Badge>
                            <AvailabilityBadge product={product} />
                          </div>
                        </div>
                        <QualityAssessmentDisclosure assessment={product.quality_assessment} />

                        <div className="flex items-center gap-3">
                          <div className="relative w-12 h-12 rounded-custom overflow-hidden border border-border shrink-0 bg-neutral-100 dark:bg-neutral-100">
                            <Image
                              src={imageUrl}
                              alt={getCommodityAlt(product.name, product.variety ?? undefined)}
                              fill
                              sizes="48px"
                              unoptimized={Boolean(product.image_url)}
                              className="object-cover"
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <strong className="text-foreground text-sm block font-semibold truncate">
                              {product.name}
                            </strong>
                            <span className="text-xs text-neutral-400 font-mono block">
                              {product.variety || t('market.not_provided')}
                            </span>
                            <span className="text-[11px] text-muted-foreground truncate block mt-0.5">
                              {product.supplier?.name ?? t('market.supplier_unavailable')}
                              {product.supplier?.rating !== null && product.supplier?.rating !== undefined
                                ? ` (★ ${product.supplier.rating})`
                                : ''}
                            </span>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="font-mono font-bold text-forest-900 dark:text-[#8FBF2E] text-base block">
                              ₹{product.price_per_unit}
                            </span>
                            <span className="text-[10px] text-neutral-400 font-mono block">/{product.unit}</span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-1">
                          <div className="text-xs">
                            <span className="text-muted-foreground block text-[11px]">{t('market.card.available')}:</span>
                            <span className={`font-mono font-bold ${status === 'depleted' || status === 'unavailable' ? 'text-red-500' : 'text-foreground'}`}>
                              {product.quantity.toLocaleString()} {product.unit}
                            </span>
                          </div>
                        </div>
                        <OrderControls
                          product={product}
                          quantity={quantityForOrder(product)}
                          onQuantityChange={value => setOrderQuantities(current => ({ ...current, [product.id]: value }))}
                          onOrder={() => void handleOrder(product)}
                          user={user}
                          authLoading={authLoading}
                          inventoryLoading={isInventoryLoading}
                          inventoryError={inventoryError}
                          isOrdering={orderingProductId === product.id}
                          anotherOrderPending={orderingProductId !== null && orderingProductId !== product.id}
                          fullWidth
                        />
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              /* BALANCED RESPONSIVE GRID VIEW (390px, 768px, 1280px, 1536px, 1920px) */
              <StaggerContainer className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-5">
                {filteredAndSortedProducts.map(product => {
                  const status = getProductAvailability(product)
                  const isOutOfStock = status === 'depleted'
                  const isUnavailable = status === 'unavailable'
                  const imageUrl = getMarketplaceImageUrl(product.image_url, getCommodityImage(product.name))
                  const harvestDate = product.harvest_date
                    ? new Date(`${product.harvest_date}T00:00:00`)
                    : null

                  return (
                    <StaggerItem key={product.id}>
                    <Card 
                      className={`overflow-hidden border border-border bg-card-bg hover:border-forest-900/40 dark:hover:border-[#8FBF2E]/40 transition-all duration-200 flex flex-col justify-between group h-full ${
                        isOutOfStock || isUnavailable ? 'opacity-70' : 'shadow-xs'
                      }`}
                    >
                      {/* Top Section: Media & Badges */}
                      <div>
                        <div className="relative aspect-[16/10] w-full overflow-hidden bg-neutral-100 dark:bg-neutral-100 border-b border-border">
                          <Image
                            src={imageUrl}
                            alt={getCommodityAlt(product.name, product.variety ?? undefined)}
                            fill
                            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, (max-width: 1536px) 33vw, 25vw"
                            unoptimized={Boolean(product.image_url)}
                            className="object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                          
                          {/* Top-Left Category Overlay Chip */}
                          <div className="absolute top-3 left-3 flex items-center gap-1.5">
                            <Badge variant="default" size="sm" className="shadow-xs">
                              {getProductCategory(product)}
                            </Badge>
                          </div>

                          {/* Top-Right Quality Grade Badge */}
                          <div className="absolute top-3 right-3 flex items-center gap-1.5">
                            <Badge 
                              variant={product.quality_grade === 'A' ? 'success' : 'default'} 
                              size="sm"
                              className="backdrop-blur-xs shadow-xs"
                            >
                              {product.quality_grade ? `Grade ${product.quality_grade}` : t('market.quality_unprovided')}
                            </Badge>
                          </div>

                          {(isOutOfStock || isUnavailable) && (
                            <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px] flex items-center justify-center">
                              <span className="px-3 py-1 rounded-custom bg-red-950/80 border border-red-500/30 text-red-300 font-mono text-xs font-bold uppercase tracking-wider">
                                {t(isUnavailable ? 'market.status.unavailable' : 'market.btn.depleted')}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Middle Section: Metadata & Produce Hierarchy */}
                        <div className="p-4 space-y-3.5">
                          
                          {/* Title & Variety Header */}
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <CardTitle className="text-lg font-bold font-display text-foreground leading-tight">
                                {product.name}
                              </CardTitle>
                              <div className="flex items-center gap-1.5 mt-1">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-custom text-[11px] font-semibold bg-neutral-100 dark:bg-neutral-100 text-neutral-700 dark:text-neutral-800 border border-border">
                                  {product.variety || t('market.not_provided')}
                                </span>
                                <span className="text-[11px] text-neutral-400 font-medium">lot</span>
                              </div>
                            </div>
                            
                            <AvailabilityBadge product={product} />
                          </div>

                          {/* Producer Information */}
                          <div className="flex items-center justify-between text-xs py-2 border-y border-border">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-semibold text-foreground truncate">
                                {product.supplier?.name ?? t('market.supplier_unavailable')}
                              </span>
                              <span className="text-neutral-400">•</span>
                              <span className="text-[11px] text-neutral-500 truncate">
                                {product.supplier?.location_lat !== null && product.supplier?.location_lat !== undefined &&
                                product.supplier.location_lng !== null && product.supplier.location_lng !== undefined
                                  ? t('market.supplier_location_available')
                                  : t('market.supplier_location_unavailable')}
                              </span>
                            </div>
                            {product.supplier?.rating !== null && product.supplier?.rating !== undefined && (
                              <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                                <Star className="w-3 h-3 fill-current" />
                                <span>{product.supplier.rating.toFixed(1)}</span>
                              </div>
                            )}
                          </div>

                          {/* Quantitative Metrics Matrix */}
                          <div className="grid grid-cols-2 gap-2 text-xs">
                            
                            {/* Available Stock Box */}
                            <div className="p-2.5 rounded-custom border border-border bg-neutral-50/70 dark:bg-card-bg/50">
                              <span className="text-[10px] text-neutral-500 uppercase tracking-wider font-bold block">
                                {t('market.card.available')}
                              </span>
                              <div className="flex items-baseline gap-1 mt-0.5">
                                <span className={`font-mono text-base font-extrabold ${isOutOfStock || isUnavailable ? 'text-red-500' : 'text-foreground'}`}>
                                  {product.quantity.toLocaleString()}
                                </span>
                                <span className="text-[11px] font-mono text-neutral-500 font-bold">{product.unit}</span>
                              </div>
                            </div>

                            {/* Reference Price Box */}
                            <div className="p-2.5 rounded-custom border border-forest-900/20 dark:border-[#8FBF2E]/30 bg-forest-900/5 dark:bg-[#8FBF2E]/10">
                              <span className="text-[10px] text-forest-900 dark:text-[#8FBF2E] uppercase tracking-wider font-bold block">
                                {t('market.card.unit_price')}
                              </span>
                              <div className="flex items-baseline gap-1 mt-0.5">
                                <span className="font-mono text-base font-extrabold text-forest-900 dark:text-[#8FBF2E]">
                                  ₹{product.price_per_unit}
                                </span>
                                <span className="text-[10px] font-mono text-forest-900/80 dark:text-[#8FBF2E]/80">/{product.unit}</span>
                              </div>
                            </div>
                          </div>

                          <QualityAssessmentDisclosure assessment={product.quality_assessment} />
                          {product.description && (
                            <p className="text-xs text-neutral-500 line-clamp-2">{product.description}</p>
                          )}
                          <div className="space-y-1.5 pt-1">
                            <div className="flex items-center gap-1 text-[11px] text-neutral-500">
                              <Calendar className="w-3 h-3 text-neutral-400" />
                              <span>
                                {harvestDate
                                  ? `${t('market.harvest_date')}${harvestDate.toLocaleDateString()}`
                                  : t('market.harvest_not_provided')}
                              </span>
                            </div>
                            <div className="text-[10px] text-neutral-400 dark:text-neutral-500 font-mono">
                              {t('market.minimum_order')}: {product.min_order_quantity} {product.unit}
                              {' · '}
                              {t('market.available_from')}: {new Date(`${product.availability_date}T00:00:00`).toLocaleDateString()}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Bottom Section: Primary Procurement Action */}
                      <div className="p-4 pt-0">
                        <OrderControls
                          product={product}
                          quantity={quantityForOrder(product)}
                          onQuantityChange={value => setOrderQuantities(current => ({ ...current, [product.id]: value }))}
                          onOrder={() => void handleOrder(product)}
                          user={user}
                          authLoading={authLoading}
                          inventoryLoading={isInventoryLoading}
                          inventoryError={inventoryError}
                          isOrdering={orderingProductId === product.id}
                          anotherOrderPending={orderingProductId !== null && orderingProductId !== product.id}
                          fullWidth
                        />
                      </div>
                    </Card>
                    </StaggerItem>
                  )
                })}
              </StaggerContainer>
            )}
          </div>
        )}
      </div>
    </div>
  )
}