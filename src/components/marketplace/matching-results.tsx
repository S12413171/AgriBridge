'use client'

import { useRef, useState } from 'react'
import Image from 'next/image'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, Badge, Button, Alert } from '../ui'
import { SupplierMatch, MatchingResult } from '@/services/matching'
import { cn } from '@/lib/utils'
import { 
  TrendingUp, 
  CheckCircle2, 
  Check, 
  Filter, 
  ChevronDown 
} from 'lucide-react'
import { getCommodityImage, getCommodityAlt } from '@/lib/commodities'
import { getMarketplaceImageUrl } from '@/lib/marketplace/catalog'
import { useLanguage } from '@/contexts/LanguageContext'

interface MatchingResultsProps {
  result: MatchingResult
  onSelectCombination?: (combination: SupplierMatch[]) => void
  onSelectSingle?: (match: SupplierMatch) => void
}

export function MatchingResults({ result, onSelectCombination, onSelectSingle }: MatchingResultsProps) {
  const { t } = useLanguage()
  const { matches, optimal_combination, total_cost, total_quantity, criteria } = result
  const [isPlacingOrder, setIsPlacingOrder] = useState(false)
  const orderSubmission = useRef(false)
  const [orderMessage, setOrderMessage] = useState('')
  const [orderMessageType, setOrderMessageType] = useState<'success' | 'error'>('success')
  const fulfillmentPercentage = criteria.required_quantity > 0
    ? Math.min(100, Math.round((total_quantity / criteria.required_quantity) * 100))
    : 0
  const matchedProductCount = new Set(matches.map(match => match.product_id)).size

  const handlePlaceOrder = async (combination: SupplierMatch[]) => {
    if (orderSubmission.current) return
    const allocatedQuantity = combination.reduce(
      (sum, match) => sum + match.allocated_quantity,
      0,
    )
    if (
      allocatedQuantity !== criteria.required_quantity ||
      combination.some(match =>
        !Number.isSafeInteger(match.allocated_quantity) ||
        match.allocated_quantity < match.min_order_quantity ||
        match.allocated_quantity > match.available_quantity,
      )
    ) {
      setOrderMessage(t('market.invalid_order_quantity'))
      setOrderMessageType('error')
      return
    }

    orderSubmission.current = true
    setIsPlacingOrder(true)
    try {
      const items = combination.map(match => ({
        product_id: match.product_id,
        quantity: match.allocated_quantity,
      }))

      const response = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          delivery_address: null,
          delivery_lat: criteria.buyer_location?.lat,
          delivery_lng: criteria.buyer_location?.lng,
          notes: 'Multi-supplier consolidated procurement order',
          idempotency_key: `matching-${crypto.randomUUID()}`,
        }),
      })

      if (response.ok) {
        const order = await response.json()
        setOrderMessage(`Consolidated order executed! Order reference: ${order.order_reference || 'Reference unavailable'}. Net amount: ₹${order.total_amount?.toLocaleString() || total_cost.toLocaleString()}`)
        setOrderMessageType('success')
        onSelectCombination?.(combination)
      } else {
        const errorData = await response.json()
        setOrderMessage(errorData.error || 'Failed to place order')
        setOrderMessageType('error')
      }
    } catch (error) {
      console.error('Matching order request failed:', {
        message: error instanceof Error ? error.message : 'Unknown order request error',
      })
      setOrderMessage('Unable to place the order right now. Please try again.')
      setOrderMessageType('error')
    } finally {
      orderSubmission.current = false
      setIsPlacingOrder(false)
    }
  }

  if (matches.length === 0) {
    return <div className="space-y-3">
      {result.excluded_missing_coordinates > 0 && (
        <Alert type="info">
          {result.excluded_missing_coordinates} otherwise eligible supplier(s) were excluded because valid coordinates are missing for the distance filter.
        </Alert>
      )}
      <Alert type="warning">{t('matching.no_matches')}</Alert>
    </div>
  }

  return (
    <div className="space-y-8">
      {result.excluded_missing_coordinates > 0 && (
        <Alert type="info">
          {result.excluded_missing_coordinates} otherwise eligible supplier(s) were excluded because valid coordinates are missing for the distance filter.
        </Alert>
      )}
      {orderMessage && (
        <Alert type={orderMessageType} onClose={() => setOrderMessage('')}>
          {orderMessage}
        </Alert>
      )}

      {/* Optimal Combination - CANONICAL MATCHING VIEW (Image 10 Screen 03) */}
      {optimal_combination.length > 0 && (
        <Card className={cn('border bg-card-bg shadow-sm overflow-hidden', 'border-primary/30', 'dark:border-primary-800')}>
          <div className={cn('border-b border-border p-5 sm:p-6', 'bg-primary/5', 'dark:bg-primary-950/40')}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className={cn('inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider mb-1', 'text-primary', 'dark:text-[#8FBF2E]')}>
                  <TrendingUp className="w-4 h-4" />
                  {t('matching.rec_tag')}
                </div>
                <CardTitle className="text-2xl font-bold font-display text-foreground">
                  {t('matching.rec_title')}
                </CardTitle>
                <CardDescription className={cn('text-xs mt-1', 'text-neutral-600', 'dark:text-neutral-400')}>
                  {t('matching.rec_desc')}
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary text-white text-xs font-mono font-bold">
                  <Check className="w-3.5 h-3.5" />
                  {fulfillmentPercentage}% {t('matching.fulfilled')} ({total_quantity} {criteria.unit})
                </span>
              </div>
            </div>

            {/* Filter pills row from Image 10 Screen 03 */}
            <div className="flex flex-wrap items-center gap-2 pt-4 text-xs">
              <span className="text-neutral-500 font-medium mr-1 flex items-center gap-1">
                <Filter className="w-3 h-3" /> {t('common.filter')}:
              </span>
              <button className={cn('px-2.5 py-1 rounded-md border border-border bg-card-bg hover:bg-neutral-100 dark:hover:bg-card-hover flex items-center gap-1 text-[11px]', 'text-neutral-600', 'dark:text-neutral-200')}>
                {t('matching.distance')} <ChevronDown className="w-3 h-3" />
              </button>
              <button className={cn('px-2.5 py-1 rounded-md border border-border bg-card-bg hover:bg-neutral-100 dark:hover:bg-card-hover flex items-center gap-1 text-[11px]', 'text-neutral-600', 'dark:text-neutral-200')}>
                {t('common.price')} <ChevronDown className="w-3 h-3" />
              </button>
              <button className={cn('px-2.5 py-1 rounded-md border border-border bg-card-bg hover:bg-neutral-100 dark:hover:bg-card-hover flex items-center gap-1 text-[11px]', 'text-neutral-600', 'dark:text-neutral-200')}>
                {t('market.table.grade')} <ChevronDown className="w-3 h-3" />
              </button>
            </div>
          </div>

          <CardContent className="p-6 space-y-6">
            {/* Volume Aggregation Segmented Meter */}
            <div className={cn('p-4 rounded-xl border border-border space-y-3', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-bold uppercase tracking-wider text-foreground">
                  {t('matching.vol_meter')}
                </span>
                <span className={cn('font-mono font-bold', 'text-primary', 'dark:text-[#8FBF2E]')}>
                  {total_quantity} {criteria.unit} {t('common.total')}
                </span>
              </div>

              {/* Segmented Bar */}
              <div className={cn('h-4 rounded-full overflow-hidden flex', 'bg-neutral-200', 'dark:bg-card-hover')}>
                {optimal_combination.map((match, idx) => {
                  const share = (match.allocated_quantity / total_quantity) * 100
                  const colorClass = idx === 0 ? 'bg-primary dark:bg-primary-500' : 'bg-[#8FBF2E] dark:bg-[#8FBF2E]/90'
                  return (
                    <div
                      key={idx}
                      style={{ width: `${share}%` }}
                      className={`${colorClass} h-full transition-all duration-300 relative group`}
                      title={`${match.farmer_name}: ${match.allocated_quantity} ${match.unit} (${Math.round(share)}%)`}
                    />
                  )
                })}
              </div>

              {/* Share Breakdown Labels */}
              <div className="flex flex-wrap items-center justify-between gap-4 pt-1 text-xs">
                <div className="flex flex-wrap gap-4">
                  {optimal_combination.map((match, idx) => {
                    const share = Math.round((match.allocated_quantity / total_quantity) * 100)
                    const dotClass = idx === 0 ? 'bg-primary' : 'bg-[#8FBF2E]'
                    return (
                      <div key={idx} className="flex items-center gap-2">
                        <span className={`w-2.5 h-2.5 rounded-full ${dotClass}`} />
                        <span className="text-foreground font-semibold">{match.farmer_name}:</span>
                        <span className="font-mono text-neutral-500">{match.allocated_quantity} {match.unit} ({share}%)</span>
                      </div>
                    )
                  })}
                </div>
                <span className={cn('text-[11px] font-mono', 'text-neutral-400', 'dark:text-neutral-500')}>
                  Target: {total_quantity} {criteria.unit}
                </span>
              </div>
            </div>

            {/* Financial Summary & Operational KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className={cn('p-4 rounded-xl border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 block">{t('order_detail.volume')}</span>
                <p className="text-2xl font-bold font-mono text-foreground mt-1">{total_quantity} {criteria.unit}</p>
                <span className="text-[10px] text-neutral-400">{fulfillmentPercentage}% {t('matching.demand_fulfilled')}</span>
              </div>

              <div className={cn('p-4 rounded-xl border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 block">{t('matching.net_proc_cost')}</span>
                <p className="text-2xl font-bold font-mono text-foreground mt-1">₹{total_cost.toLocaleString()}</p>
                <span className="text-[10px] text-neutral-400 font-mono">
                  {total_quantity > 0
                    ? `${t('matching.average')}: ₹${(total_cost / total_quantity).toFixed(2)} / ${criteria.unit}`
                    : t('matching.no_allocations')}
                </span>
              </div>

              <div className={cn('p-4 rounded-xl border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 block">{t('matching.suppliers_combined')}</span>
                <p className="text-2xl font-bold font-mono text-foreground mt-1">{optimal_combination.length}</p>
                <span className="text-[10px] text-neutral-400">{t('matching.live_allocations')}</span>
              </div>

              <div className={cn('p-4 rounded-xl border', 'bg-emerald-50/80', 'dark:bg-emerald-950/40', 'border-emerald-200', 'dark:border-emerald-800')}>
                <span className={cn('text-[11px] font-bold uppercase tracking-wider block', 'text-emerald-800', 'dark:text-emerald-300')}>
                  {t('matching.products_matched')}
                </span>
                <p className={cn('text-2xl font-bold font-mono mt-1', 'text-emerald-700', 'dark:text-emerald-400')}>
                  {matchedProductCount}
                </p>
                <span className={cn('text-[10px]', 'text-emerald-600', 'dark:text-emerald-400')}>
                  {t('matching.live_listings_matched')}
                </span>
              </div>
            </div>

            {/* Allocated Supplier Cards - Image 10 Screen 03 Layout */}
            <div className="space-y-4 pt-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-500">
                {t('matching.allocated_lots')}
              </h4>

              {optimal_combination.map((match, index) => (
                <div 
                  key={match.product_id} 
                  className="p-5 rounded-xl border border-border bg-card-bg space-y-4 hover:border-primary/50 transition-colors"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border">
                    <div className="flex items-center gap-3.5">
                      {/* Produce thumbnail from Image 10 Screen 03 */}
                      <div className={cn('relative w-14 h-14 rounded-custom overflow-hidden border border-border shrink-0', 'bg-neutral-100', 'dark:bg-card-hover')}>
                        <Image
                          src={getMarketplaceImageUrl(match.image_url, getCommodityImage(match.product_name))}
                          alt={getCommodityAlt(match.product_name, match.quality_grade ?? undefined)}
                          fill
                          sizes="56px"
                          unoptimized={Boolean(match.image_url)}
                          className="object-cover"
                        />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="h-5 w-5 rounded-full bg-primary text-white text-[11px] font-bold flex items-center justify-center">
                            {index + 1}
                          </span>
                          <h3 className="font-bold text-base sm:text-lg text-foreground font-display">{match.farmer_name}</h3>
                          <Badge variant="success" size="sm">Rank #{index + 1} Match</Badge>
                        </div>
                        <p className="text-xs text-neutral-500 mt-0.5">
                          {match.product_name} • {match.quality_grade ? `Grade ${match.quality_grade}` : t('market.quality_unprovided')}
                        </p>
                      </div>
                    </div>

                    <div className="text-right sm:text-right flex sm:flex-col items-baseline sm:items-end justify-between sm:justify-center">
                      <span className={cn('text-base font-bold font-mono', 'text-primary', 'dark:text-[#8FBF2E]')}>
                        Score: {match.match_score}/100
                      </span>
                      <span className="text-[11px] text-neutral-500">Evaluated Match Score</span>
                    </div>
                  </div>

                  {/* Commercials Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className={cn('p-3 rounded-lg border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                      <span className="text-neutral-500 block text-[11px]">Allocated Lot</span>
                      <span className="font-bold text-foreground font-mono text-sm">{match.allocated_quantity} {match.unit}</span>
                      <span className="block text-[10px] text-muted-foreground">
                        {t('market.minimum_order')}: {match.min_order_quantity} {match.unit}
                      </span>
                    </div>

                    <div className={cn('p-3 rounded-lg border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                      <span className="text-neutral-500 block text-[11px]">Unit Price</span>
                      <span className="font-bold text-foreground font-mono text-sm">₹{match.price_per_unit} / {match.unit}</span>
                    </div>

                    <div className={cn('p-3 rounded-lg border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                      <span className="text-neutral-500 block text-[11px]">Lot Subtotal</span>
                      <span className="font-bold text-foreground font-mono text-sm">₹{(match.allocated_quantity * match.price_per_unit).toLocaleString()}</span>
                    </div>

                    <div className={cn('p-3 rounded-lg border border-border', 'bg-neutral-50/70', 'dark:bg-card-bg/60')}>
                      <span className="text-neutral-500 block text-[11px]">Proximity Distance</span>
                      <span className="font-bold text-foreground font-mono text-sm">
                        {match.distance === null ? t('matching.distance_not_evaluated') : `${Math.round(match.distance)} km`}
                      </span>
                    </div>
                  </div>

                  {/* Feature Tags with truthful neutral wording */}
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className={cn('px-2.5 py-0.5 rounded-full font-medium border border-primary/20', 'bg-primary/10', 'text-primary', 'dark:text-[#8FBF2E]')}>
                      {match.quality_grade ? `Grade ${match.quality_grade}` : t('market.quality_unprovided')}
                    </span>
                    <span className={cn('px-2.5 py-0.5 rounded-full font-medium', 'bg-neutral-100', 'dark:bg-card-hover', 'text-neutral-700', 'dark:text-neutral-200')}>
                      {t('matching.live_listing')}
                    </span>
                    <span className={cn('px-2.5 py-0.5 rounded-full font-medium', 'bg-neutral-100', 'dark:bg-card-hover', 'text-neutral-700', 'dark:text-neutral-200')}>
                      {match.distance === null
                        ? t('matching.distance_not_evaluated')
                        : t('matching.distance_evaluated')}
                    </span>
                    <span className={cn('px-2.5 py-0.5 rounded-full font-medium', 'bg-neutral-100', 'dark:bg-card-hover', 'text-neutral-700', 'dark:text-neutral-200')}>
                      Reliability considered
                    </span>
                  </div>

                  {/* Transparent Six-Factor Breakdown Tags */}
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 block">
                      Factor Evaluation (100 Points Total):
                    </span>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
                      <div className={cn('p-2 rounded font-mono text-center', 'bg-neutral-100', 'dark:bg-card-hover/70', 'text-neutral-700', 'dark:text-neutral-200')}>
                        <span className="block text-[10px] text-neutral-500 uppercase">Quantity</span>
                        <span className="font-bold text-foreground">{match.score_breakdown.quantity_match}/20</span>
                      </div>
                      <div className={cn('p-2 rounded font-mono text-center', 'bg-neutral-100', 'dark:bg-card-hover/70', 'text-neutral-700', 'dark:text-neutral-200')}>
                        <span className="block text-[10px] text-neutral-500 uppercase">Price</span>
                        <span className="font-bold text-foreground">{match.score_breakdown.price_competitiveness}/20</span>
                      </div>
                      <div className={cn('p-2 rounded font-mono text-center', 'bg-neutral-100', 'dark:bg-card-hover/70', 'text-neutral-700', 'dark:text-neutral-200')}>
                        <span className="block text-[10px] text-neutral-500 uppercase">Proximity</span>
                        <span className="font-bold text-foreground">{match.score_breakdown.proximity}/20</span>
                      </div>
                      <div className={cn('p-2 rounded font-mono text-center', 'bg-neutral-100', 'dark:bg-card-hover/70', 'text-neutral-700', 'dark:text-neutral-200')}>
                        <span className="block text-[10px] text-neutral-500 uppercase">Quality</span>
                        <span className="font-bold text-foreground">{match.score_breakdown.quality_match}/15</span>
                      </div>
                      <div className={cn('p-2 rounded font-mono text-center', 'bg-neutral-100', 'dark:bg-card-hover/70', 'text-neutral-700', 'dark:text-neutral-200')}>
                        <span className="block text-[10px] text-neutral-500 uppercase">Availability</span>
                        <span className="font-bold text-foreground">{match.score_breakdown.availability}/15</span>
                      </div>
                      <div className={cn('p-2 rounded font-mono text-center', 'bg-neutral-100', 'dark:bg-card-hover/70', 'text-neutral-700', 'dark:text-neutral-200')}>
                        <span className="block text-[10px] text-neutral-500 uppercase">Reliability</span>
                        <span className="font-bold text-foreground">{match.score_breakdown.farmer_reliability}/10</span>
                      </div>
                    </div>
                  </div>

                  {/* Allocation Rationale */}
                  {match.match_reasons && match.match_reasons.length > 0 && (
                    <div className={cn('p-3 rounded-lg border border-border text-xs', 'bg-neutral-50/80', 'dark:bg-card-bg/60', 'text-neutral-600', 'dark:text-neutral-400')}>
                      <span className="font-semibold text-foreground">{t('matching.decision_rationale')}: </span>
                      {match.match_reasons.join('; ')}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Primary Order Action Button */}
            {onSelectCombination && (
              <div className="pt-2">
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full h-13 text-base font-semibold shadow-sm rounded-lg"
                  onClick={() => handlePlaceOrder(optimal_combination)}
                  isLoading={isPlacingOrder}
                  leftIcon={<CheckCircle2 className="w-5 h-5" />}
                >
                  {t('matching.btn_dispatch')}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* All Available Suppliers Card */}
      <Card className="border border-border bg-card-bg shadow-sm">
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-bold font-display text-foreground">
            {t('matching.all_evaluated')} ({matches.length})
          </CardTitle>
          <CardDescription className="text-xs text-neutral-500">
            {t('matching.all_evaluated_desc')}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-6">
          <div className="space-y-4">
            {matches.map((match) => (
              <div 
                key={match.product_id}
                className="p-4 rounded-xl border border-border bg-card-bg hover:border-primary/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h4 className="font-semibold text-foreground text-sm font-display">{match.farmer_name}</h4>
                    <span className={cn('text-xs px-2 py-0.5 rounded font-mono', 'bg-neutral-100', 'dark:bg-card-hover', 'text-neutral-600', 'dark:text-neutral-200')}>
                      {match.available_quantity} {match.unit}
                    </span>
                    <span className={cn('text-xs font-semibold font-mono', 'text-primary', 'dark:text-[#8FBF2E]')}>
                      ₹{match.price_per_unit}/{match.unit}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500">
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
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <span className={cn('font-bold text-sm font-mono block', 'text-primary', 'dark:text-[#8FBF2E]')}>
                      {match.match_score}/100
                    </span>
                    <span className="text-[10px] text-neutral-500">{t('matching.match_score')}</span>
                  </div>
                  {onSelectSingle && (
                    <Button 
                      variant="outline" 
                      size="sm"
                      onClick={() => onSelectSingle(match)}
                      className="text-xs rounded-md"
                    >
                      {t('matching.select_lot')}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}