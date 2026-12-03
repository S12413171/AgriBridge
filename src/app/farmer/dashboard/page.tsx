'use client'

import React, { useEffect, useState, useMemo, useCallback } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { 
  Card, 
  CardContent, 
  CardHeader, 
  CardTitle, 
  CardDescription, 
  Button, 
  Alert, 
  LoadingSpinner, 
  Badge 
} from '@/components/ui'
import { 
  Sprout, 
  TrendingUp, 
  Package, 
  Plus, 
  ClipboardList, 
  User, 
  ArrowRight,
  ShieldCheck,
  Scale,
  Layers,
  ScanSearch,
} from 'lucide-react'

import { useLanguage } from '@/contexts/LanguageContext'
import { useFarmerProfile } from '@/hooks/useCurrentUser'
import { Order, formatOrderStatus } from '@/types/orders'
import { getCommodityImage, getCommodityAlt } from '@/lib/commodities'
import { Reveal, StaggerContainer, StaggerItem, MotionCard } from '@/components/motion'

interface FarmerInventoryItem {
  id: string
  product_id?: string
  product_name: string
  product_variety?: string
  variety?: string
  name?: string
  available_quantity?: number
  quantity?: number
  unit: string
  price_per_unit: number
  category?: string
  quality_grade?: string
  is_available?: boolean
}

interface FarmerAllocation {
  order_id: string
  order_reference: string
  product_name: string
  product_variety: string
  quantity: number
  unit: string
  price_per_unit: number
  total_payout: number
  status: Order['status']
  buyer_name: string
  created_at: string
}

export default function FarmerDashboardPage() {
  const { t } = useLanguage()
  const farmerProfile = useFarmerProfile()

  const [inventory, setInventory] = useState<FarmerInventoryItem[]>([])
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const fetchDashboardData = useCallback(async () => {
    setError('')
    setLoading(true)
    try {
      // 1. Fetch live inventory for this farmer
      const [inventoryResponse, ordersResponse] = await Promise.all([
        fetch('/api/inventory', { cache: 'no-store' }),
        fetch('/api/orders', { cache: 'no-store' }),
      ])
      const [invData, ordersData] = await Promise.all([
        inventoryResponse.json(),
        ordersResponse.json(),
      ])
      if (!inventoryResponse.ok) {
        throw new Error(typeof invData?.error === 'string' ? invData.error : 'Failed to load inventory')
      }
      if (!ordersResponse.ok) {
        throw new Error(typeof ordersData?.error === 'string' ? ordersData.error : 'Failed to load farmer orders')
      }
      if (!Array.isArray(invData) || !Array.isArray(ordersData)) {
        throw new Error('The dashboard received an invalid server response')
      }
      setInventory(invData.map((item: Record<string, unknown>) => ({
        id: String(item.id),
        product_id: String(item.id),
        product_name: String(item.name ?? ''),
        product_variety: typeof item.variety === 'string' ? item.variety : '',
        variety: typeof item.variety === 'string' ? item.variety : '',
        name: typeof item.name === 'string' ? item.name : '',
        quantity: Number(item.quantity ?? 0),
        available_quantity: Number(item.quantity ?? 0),
        unit: String(item.unit ?? 'kg'),
        price_per_unit: Number(item.price_per_unit ?? 0),
        category: typeof item.category === 'string' ? item.category : undefined,
        quality_grade: typeof item.quality_grade === 'string' ? item.quality_grade : undefined,
        is_available: item.is_available === true,
      })))
      setOrders(ordersData as Order[])
    } catch (err: unknown) {
      console.error('Error fetching farmer dashboard data:', err)
      setInventory([])
      setOrders([])
      setError(err instanceof Error ? err.message : 'Failed to load dashboard data')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(fetchDashboardData)
  }, [fetchDashboardData])

  // The server returns only this farmer's allocations, including for shared orders.
  const allocations: FarmerAllocation[] = useMemo(() => {
    const list: FarmerAllocation[] = []
    orders.forEach(order => {
      if (Array.isArray(order.items)) {
        order.items.forEach(item => {
          list.push({
              order_id: order.id,
              order_reference: order.order_reference || 'Reference unavailable',
              product_name: item.product_name,
              product_variety: item.product_variety || '',
              quantity: item.quantity,
              unit: item.unit || 'kg',
              price_per_unit: item.price_per_unit,
              total_payout: item.subtotal || (item.quantity * item.price_per_unit),
              status: item.fulfillment_status || order.status,
              buyer_name: order.buyer_name || 'Designated Buyer',
              created_at: order.created_at
            })
        })
      }
    })
    return list
  }, [orders])

  // 100% Calculated Metrics (Per User Constraint #1 — ZERO hardcoding)
  const metrics = useMemo(() => {
    // Total realized payout for this farmer from verified allocations
    const realizedEarnings = allocations
      .filter(allocation => allocation.status === 'delivered')
      .reduce((sum, allocation) => sum + allocation.total_payout, 0)
    
    // Active allocations in progress
    const activeAllocationsCount = new Set(allocations
      .filter(allocation => ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped'].includes(allocation.status))
      .map(allocation => allocation.order_id)).size

    // Total available stock across active crop lots
    const availableStockByUnit = inventory.reduce<Record<string, number>>((totals, item) => {
      const quantity = item.available_quantity ?? item.quantity ?? 0
      if (item.is_available && quantity > 0) totals[item.unit] = (totals[item.unit] ?? 0) + quantity
      return totals
    }, {})

    const activeLotsCount = inventory.filter(item => item.is_available && (item.quantity ?? 0) > 0).length

    return {
      realizedEarnings,
      activeAllocationsCount,
      availableStockByUnit,
      activeLotsCount
    }
  }, [allocations, inventory])

  const workflowCounts = useMemo(() => ({
    awaitingConfirmation: allocations.filter((allocation) => allocation.status === 'pending').length,
    preparing: allocations.filter((allocation) => ['confirmed', 'processing'].includes(allocation.status)).length,
    readyForPickup: allocations.filter((allocation) => allocation.status === 'ready_for_pickup').length,
  }), [allocations])

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] py-16">
        <LoadingSpinner size="lg" />
        <p className="mt-4 text-xs font-mono text-muted-foreground">{t('common.loading')}</p>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      {error && (
        <Alert type="error" onClose={() => setError('')}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void fetchDashboardData()}>
              Retry
            </Button>
          </div>
        </Alert>
      )}

      {/* Hero Operational Banner */}
      <Reveal>
        <div className="relative rounded-2xl overflow-hidden border border-border bg-linear-to-r from-forest-900 via-primary-900 to-[#1F3D2B] text-white p-6 sm:p-8 shadow-xs">
          <div className="relative z-10 max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 text-xs font-semibold text-emerald-300 backdrop-blur-xs border border-white/10">
              <Sprout className="w-3.5 h-3.5 text-emerald-400" />
              <span>{t('farmer.dashboard.banner_tag')}</span>
            </div>
            
            <h1 className="text-2xl sm:text-3xl font-extrabold font-display tracking-tight text-white">
              {t('farmer.dashboard.banner_title')}
            </h1>
            
            <p className="text-xs sm:text-sm text-neutral-200 leading-relaxed">
              {t('farmer.dashboard.banner_desc')}
            </p>

            <div className="pt-2 flex flex-wrap gap-3">
              <Link href="/farmer/products">
                <Button variant="secondary" size="sm" className="bg-white text-forest-900 hover:bg-neutral-100 font-bold shadow-xs">
                  <Plus className="w-3.5 h-3.5 mr-1.5" />
                  {t('farmer.dashboard.btn_list')}
                </Button>
              </Link>
              <Link href="/farmer/orders">
                <Button variant="outline" size="sm" className="text-white border-white/30 hover:bg-white/10">
                  <ClipboardList className="w-3.5 h-3.5 mr-1.5" />
                  {t('farmer.dashboard.btn_orders')}
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </Reveal>

      {/* Factual Producer KPI Cards */}
      <StaggerContainer className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1: Realized Earnings */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('farmer.dashboard.kpi_revenue')}
              </CardDescription>
              <CardTitle className="text-2xl font-bold font-mono text-foreground mt-0.5">
                ₹{metrics.realizedEarnings.toLocaleString()}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-primary dark:text-[#8FBF2E] font-medium truncate">
                <TrendingUp className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{t('farmer.dashboard.kpi_revenue_sub')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>

        {/* KPI 2: Active Allocations */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('farmer.dashboard.kpi_allocations')}
              </CardDescription>
              <CardTitle className="text-2xl font-bold font-mono text-foreground mt-0.5">
                {metrics.activeAllocationsCount}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-muted-foreground truncate">
                <Package className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{t('farmer.dashboard.kpi_allocations_sub')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>

        {/* KPI 3: Available Produce Stock */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('farmer.dashboard.kpi_available_stock')}
              </CardDescription>
              <CardTitle className="text-2xl font-bold font-mono text-foreground mt-0.5">
                {Object.keys(metrics.availableStockByUnit).length === 0
                  ? '0'
                  : Object.entries(metrics.availableStockByUnit)
                    .map(([unit, quantity]) => `${quantity.toLocaleString()} ${unit}`)
                    .join(' · ')}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-muted-foreground truncate">
                <Scale className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{t('farmer.dashboard.kpi_available_stock_sub')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>

        {/* KPI 4: Active Lots Listed */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('farmer.dashboard.kpi_active_lots')}
              </CardDescription>
              <CardTitle className="text-2xl font-bold font-mono text-foreground mt-0.5">
                {metrics.activeLotsCount}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-muted-foreground truncate">
                <Layers className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{t('farmer.dashboard.kpi_active_lots_sub')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>
      </StaggerContainer>

      <section aria-labelledby="farmer-order-progress" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="farmer-order-progress" className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
              Order actions
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">Counts are based on your returned supplier allocations.</p>
          </div>
          <Link href="/farmer/orders" className="text-xs font-semibold text-primary hover:underline">
            Open order management
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { label: 'Awaiting your confirmation', count: workflowCounts.awaitingConfirmation, color: 'text-amber-600 dark:text-amber-400' },
            { label: 'In preparation', count: workflowCounts.preparing, color: 'text-violet-600 dark:text-violet-400' },
            { label: 'Ready for pickup', count: workflowCounts.readyForPickup, color: 'text-sky-600 dark:text-sky-400' },
          ].map((item) => (
            <Link
              key={item.label}
              href="/farmer/orders"
              className="rounded-lg border border-border bg-card-bg p-4 transition hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <span className="block text-xs text-muted-foreground">{item.label}</span>
              <span className={`mt-1 block text-2xl font-bold tabular-nums ${item.color}`}>
                {item.count}
              </span>
              <span className="mt-1 block text-[11px] text-muted-foreground">Supplier allocations</span>
            </Link>
          ))}
        </div>
      </section>

      {/* Operational Shortcuts */}
      <StaggerContainer className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <StaggerItem>
          <Link href="/farmer/products">
            <div className="p-4 rounded-xl border border-border bg-card-bg hover:border-primary/50 transition-colors flex items-center gap-3 shadow-xs h-full">
              <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary dark:text-[#8FBF2E] flex items-center justify-center shrink-0">
                <Plus className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">{t('farmer.dashboard.action_manage')}</p>
                <p className="text-[10px] text-muted-foreground truncate">{t('farmer.dashboard.action_manage_sub')}</p>
              </div>
            </div>
          </Link>
        </StaggerItem>

        <StaggerItem>
          <Link href="/farmer/orders">
            <div className="p-4 rounded-xl border border-border bg-card-bg hover:border-primary/50 transition-colors flex items-center gap-3 shadow-xs h-full">
              <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary dark:text-[#8FBF2E] flex items-center justify-center shrink-0">
                <ClipboardList className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">{t('farmer.dashboard.action_track')}</p>
                <p className="text-[10px] text-muted-foreground truncate">{t('farmer.dashboard.action_track_sub')}</p>
              </div>
            </div>
          </Link>
        </StaggerItem>

        <StaggerItem>
          <Link href="/farmer/profile">
            <div className="p-4 rounded-xl border border-border bg-card-bg hover:border-primary/50 transition-colors flex items-center gap-3 shadow-xs h-full">
              <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary dark:text-[#8FBF2E] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">{t('farmer.dashboard.action_payouts')}</p>
                <p className="text-[10px] text-muted-foreground truncate">{t('farmer.dashboard.action_payouts_sub')}</p>
              </div>
            </div>
          </Link>
        </StaggerItem>

        <StaggerItem>
          <Link href="/farmer/profile">
            <div className="p-4 rounded-xl border border-border bg-card-bg hover:border-primary/50 transition-colors flex items-center gap-3 shadow-xs h-full">
              <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary dark:text-[#8FBF2E] flex items-center justify-center shrink-0">
                <User className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">{t('farmer.dashboard.action_profile')}</p>
                <p className="text-[10px] text-muted-foreground truncate">{farmerProfile.name}</p>
              </div>
            </div>
          </Link>
        </StaggerItem>

        <StaggerItem>
          <Link href="/farmer/quality">
            <div className="p-4 rounded-xl border border-border bg-card-bg hover:border-primary/50 transition-colors flex items-center gap-3 shadow-xs h-full">
              <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary dark:text-[#8FBF2E] flex items-center justify-center shrink-0">
                <ScanSearch className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground truncate">Assess produce</p>
                <p className="text-[10px] text-muted-foreground truncate">Optional image check</p>
              </div>
            </div>
          </Link>
        </StaggerItem>
      </StaggerContainer>

      {/* Recent Produce Lot Allocations */}
      <Reveal delay={0.1}>
        <Card className="border border-border bg-card-bg shadow-xs overflow-hidden">
        <CardHeader className="p-5 border-b border-border pb-4 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-bold font-display text-foreground">
              {t('farmer.dashboard.recent_allocations')}
            </CardTitle>
            <CardDescription className="text-xs text-muted-foreground mt-0.5">
              {t('farmer.dashboard.recent_allocations_sub')}
            </CardDescription>
          </div>
          <Link href="/farmer/orders">
            <Button variant="outline" size="sm" className="text-xs h-8">
              {t('farmer.dashboard.view_all_allocations')}
              <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
            </Button>
          </Link>
        </CardHeader>
        <CardContent className="p-4 sm:p-6">
          {allocations.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground font-mono">
              {t('farmer.dashboard.empty_allocations')}
            </div>
          ) : (
            <div className="space-y-3">
              {allocations.map((alloc) => {
                const dateStr = new Date(alloc.created_at).toLocaleDateString('en-GB', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric'
                })

                return (
                  <div 
                    key={`${alloc.order_id}-${alloc.product_name}`}
                    className="p-4 rounded-xl border border-border bg-neutral-50/60 dark:bg-card-bg/50 hover:border-primary/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3">
                      {/* Commodity Visual Image */}
                      <div className="relative w-12 h-12 rounded-lg overflow-hidden border border-border shrink-0 bg-neutral-100 dark:bg-neutral-100">
                        <Image
                          src={getCommodityImage(alloc.product_name)}
                          alt={getCommodityAlt(alloc.product_name, alloc.product_variety)}
                          fill
                          sizes="48px"
                          className="object-cover"
                        />
                      </div>

                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <strong className="text-foreground text-sm font-semibold">
                            {alloc.product_name} {alloc.product_variety ? `(${alloc.product_variety})` : ''}
                          </strong>
                          <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-primary/10 text-primary dark:text-[#8FBF2E] border border-primary/20">
                            {alloc.quantity} {alloc.unit}
                          </span>
                          <span className="text-xs font-mono text-muted-foreground">
                            @ ₹{alloc.price_per_unit}/{alloc.unit}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-bold text-foreground whitespace-nowrap">#{alloc.order_reference}</span>
                          <span>•</span>
                          <span>{t('farmer.dashboard.destination')}: <strong className="text-foreground">{alloc.buyer_name}</strong></span>
                          <span>•</span>
                          <span>{t('farmer.dashboard.placed_on')} {dateStr}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-border">
                      <div className="text-left sm:text-right">
                        <span className="text-base font-bold font-mono text-foreground block">
                          ₹{alloc.total_payout.toLocaleString()}
                        </span>
                        <Badge 
                          variant={alloc.status === 'delivered' ? 'success' : alloc.status === 'confirmed' ? 'primary' : 'warning'} 
                          size="sm"
                        >
                          {formatOrderStatus(alloc.status)}
                        </Badge>
                      </div>
                      
                      <Link href="/farmer/orders">
                        <Button variant="outline" size="sm" className="text-xs h-8">
                          {t('farmer.dashboard.update_lot_btn')}
                        </Button>
                      </Link>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>
      </Reveal>
    </div>
  )
}
