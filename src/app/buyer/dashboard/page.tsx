'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, Button, Badge, Alert, LoadingSpinner } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'
import { useLanguage } from '@/contexts/LanguageContext'
import { useHydrated } from '@/hooks/useHydrated'
import { Order, formatOrderStatus } from '@/types/orders'
import { normalizeOrders } from '@/lib/orders/normalize'
import { DemandForecast, RouteOptimization } from '@/components/ai'
import { DemoGuide } from '@/components/shared'
import { 
  TrendingUp, 
  Package, 
  ArrowRight, 
  Sparkles, 
  Route, 
  BarChart3, 
  ShieldCheck, 
  Scale, 
  Store, 
  ArrowUpRight, 
  Users,
  Lock,
} from 'lucide-react'
import { motion, AnimatePresence } from 'motion/react'
import { Reveal, StaggerContainer, StaggerItem, MotionCard } from '@/components/motion'

export default function BuyerDashboardPage() {
  const { user } = useAuth()
  const { t } = useLanguage()
  
  const [activeTab, setActiveTab] = useState<'overview' | 'forecast' | 'logistics'>('overview')
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const mounted = useHydrated()
  const fetchInProgress = useRef(false)

  // Interactive Chart States (Metric Mode, Hover, Selection Lock)
  const [metricMode, setMetricMode] = useState<'volume' | 'value' | 'share'>('volume')
  const [hoveredCommodity, setHoveredCommodity] = useState<string | null>(null)
  const [selectedCommodity, setSelectedCommodity] = useState<string | null>(null)
  const [hoveredSupplier, setHoveredSupplier] = useState<string | null>(null)
  const [selectedSupplier, setSelectedSupplier] = useState<string | null>(null)

  const fetchOrders = useCallback(async () => {
    if (fetchInProgress.current) return
    fetchInProgress.current = true
    setLoading(true)
    try {
      const response = await fetch('/api/orders', { cache: 'no-store' })
      if (!response.ok) {
        throw new Error('Order history request failed')
      }
      const payload: unknown = await response.json()
      setOrders(normalizeOrders(payload))
      setError('')
    } catch (fetchError: unknown) {
      console.error('Error fetching buyer orders:', {
        message: fetchError instanceof Error ? fetchError.message : 'Unknown order history error',
      })
      setOrders([])
      setError('Unable to load order history. Please retry.')
    } finally {
      fetchInProgress.current = false
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(fetchOrders)
    const refreshVisibleOrders = () => {
      if (document.visibilityState === 'visible') void fetchOrders()
    }
    window.addEventListener('focus', refreshVisibleOrders)
    document.addEventListener('visibilitychange', refreshVisibleOrders)
    return () => {
      window.removeEventListener('focus', refreshVisibleOrders)
      document.removeEventListener('visibilitychange', refreshVisibleOrders)
    }
  }, [fetchOrders])

  const metrics = useMemo(() => {
    const totalOrders = orders.length
    const activeOrders = orders.filter(o => !['delivered', 'cancelled', 'rejected'].includes(o.status)).length
    const completedOrders = orders.filter(o => o.status === 'delivered').length
    const procurementOrders = orders.filter(o => o.status !== 'cancelled' && o.status !== 'rejected')
    const volumeByUnit: Record<string, number> = {}
    const supplierIds = new Set<string>()

    procurementOrders.forEach(order => {
      order.items.forEach(item => {
        if (Number.isFinite(item.quantity) && item.quantity > 0) {
          volumeByUnit[item.unit] = (volumeByUnit[item.unit] || 0) + item.quantity
        }
        if (item.farmer_id) supplierIds.add(item.farmer_id)
      })
    })

    const savings = procurementOrders
      .map(order => order.intermediary_savings)
      .filter((amount): amount is number => typeof amount === 'number' && Number.isFinite(amount) && amount > 0)

    return {
      totalOrders,
      activeOrders,
      completedOrders,
      volumeByUnit,
      totalSpendRupees: procurementOrders.reduce((total, order) => total + order.total_amount, 0),
      totalIntermediarySavings: savings.reduce((total, amount) => total + amount, 0),
      savingsOrderCount: savings.length,
      supplierCount: supplierIds.size,
    }
  }, [orders])

  const workflowCounts = useMemo(() => ({
    awaitingSupplier: orders.filter((order) => order.status === 'pending').length,
    preparing: orders.filter((order) => ['confirmed', 'processing'].includes(order.status)).length,
    readyForPickup: orders.filter((order) => order.status === 'ready_for_pickup').length,
    inTransit: orders.filter((order) => order.status === 'shipped').length,
    delivered: orders.filter((order) => order.status === 'delivered').length,
  }), [orders])
  const firstInTransitOrder = orders.find((order) => order.status === 'shipped')

  const { commodityChartData, supplierChartData } = useMemo(() => {
    const procurementOrders = orders.filter(order => order.status !== 'cancelled' && order.status !== 'rejected')
    const totalSpend = procurementOrders.reduce((total, order) => total + order.total_amount, 0)
    const volumeTotalsByUnit: Record<string, number> = {}

    const commodityMap: Record<string, {
      name: string
      volume: number
      spend: number
      unit: string
      variety?: string
      suppliers: Array<{
        id: string
        name: string
        volume: number
        spend: number
        pricePerUnit: number
        variety?: string
      }>
    }> = {}

    const supplierMap: Record<string, {
      name: string
      volume: number
      spend: number
      unit: string
      commodities: Array<{
        name: string
        volume: number
        spend: number
        variety?: string
      }>
    }> = {}

    procurementOrders.forEach(order => order.items.forEach(item => {
      const unit = item.unit || 'unit unavailable'
      const crop = item.product_name.trim() || 'Product name unavailable'
      const commodityName = `${crop} (${unit})`
      const commodityKey = `${crop}\u0000${unit}`
      const volume = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 0
      const spend = Number.isFinite(item.subtotal) && item.subtotal >= 0
        ? item.subtotal
        : volume * item.price_per_unit
      const unitPrice = volume > 0 ? spend / volume : 0
      volumeTotalsByUnit[unit] = (volumeTotalsByUnit[unit] || 0) + volume

      if (!commodityMap[commodityKey]) {
        commodityMap[commodityKey] = {
          name: commodityName,
          volume: 0,
          spend: 0,
          unit,
          variety: item.product_variety,
          suppliers: [],
        }
      }
      commodityMap[commodityKey].volume += volume
      commodityMap[commodityKey].spend += spend

      if (item.farmer_id && item.farmer_name.trim()) {
        const supplierName = `${item.farmer_name} (${unit})`
        const supplierKey = `${item.farmer_id}\u0000${unit}`
        const existingSupplier = commodityMap[commodityKey].suppliers.find(s => s.id === item.farmer_id)
        if (existingSupplier) {
          existingSupplier.volume += volume
          existingSupplier.spend += spend
        } else {
          commodityMap[commodityKey].suppliers.push({
            id: item.farmer_id,
            name: supplierName,
            volume,
            spend,
            pricePerUnit: unitPrice,
            variety: item.product_variety,
          })
        }

        if (!supplierMap[supplierKey]) {
          supplierMap[supplierKey] = {
            name: supplierName,
            volume: 0,
            spend: 0,
            unit,
            commodities: [],
          }
        }
        supplierMap[supplierKey].volume += volume
        supplierMap[supplierKey].spend += spend

        const existingCommodity = supplierMap[supplierKey].commodities.find(c => c.name === commodityName)
        if (existingCommodity) {
          existingCommodity.volume += volume
          existingCommodity.spend += spend
        } else {
          supplierMap[supplierKey].commodities.push({
            name: commodityName,
            volume,
            spend,
            variety: item.product_variety,
          })
        }
      }
    }))

    const commodityList = Object.values(commodityMap).map(commodity => ({
      ...commodity,
      volumeShare: volumeTotalsByUnit[commodity.unit] > 0
        ? (commodity.volume / volumeTotalsByUnit[commodity.unit]) * 100
        : 0,
      spendShare: totalSpend > 0 ? (commodity.spend / totalSpend) * 100 : 0,
      avgRate: commodity.volume > 0 ? commodity.spend / commodity.volume : 0,
    }))

    const supplierList = Object.values(supplierMap).map(supplier => ({
      ...supplier,
      volumeShare: volumeTotalsByUnit[supplier.unit] > 0
        ? (supplier.volume / volumeTotalsByUnit[supplier.unit]) * 100
        : 0,
      spendShare: totalSpend > 0 ? (supplier.spend / totalSpend) * 100 : 0,
      avgRate: supplier.volume > 0 ? supplier.spend / supplier.volume : 0,
    }))

    return {
      commodityChartData: commodityList,
      supplierChartData: supplierList,
    }
  }, [orders])

  // Active hover/selection helpers for linked interactivity
  const activeCommodity = selectedCommodity || hoveredCommodity
  const activeSupplier = selectedSupplier || hoveredSupplier

  const isCommodityLinkedToSupplier = useCallback((commodityName: string) => {
    if (!activeSupplier) return true
    const supp = supplierChartData.find(s => s.name === activeSupplier)
    return supp ? supp.commodities.some(c => c.name === commodityName) : false
  }, [activeSupplier, supplierChartData])

  const isSupplierLinkedToCommodity = useCallback((supplierName: string) => {
    if (!activeCommodity) return true
    const comm = commodityChartData.find(c => c.name === activeCommodity)
    return comm ? comm.suppliers.some(s => s.name === supplierName) : false
  }, [activeCommodity, commodityChartData])

  return (
    <div className="space-y-8 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 transition-colors duration-200">
      {error && (
        <Alert type="error" onClose={() => setError('')}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void fetchOrders()}>
              Retry
            </Button>
          </div>
        </Alert>
      )}
      
      {/* Demo Guide */}
      <DemoGuide />

      {/* HEADER: High-End Procurement Workspace Context */}
      <Reveal>
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-border">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-forest-900/10 dark:bg-emerald-950/70 border border-forest-900/20 dark:border-emerald-800 text-xs font-semibold text-forest-900 dark:text-[#8FBF2E]">
            <Sparkles className="w-3.5 h-3.5" />
            <span>{t('buyer.badge')}</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold font-display tracking-tight text-foreground">
            {t('buyer.welcome')} {user?.email ? user.email.split('@')[0] : ''}
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 dark:text-neutral-400">
            {t('buyer.subtitle')}
          </p>
        </div>

        {/* Header Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <Link href="/buyer/matching">
            <Button variant="primary" size="sm" className="text-xs font-semibold h-9 shadow-xs">
              <Sparkles className="w-3.5 h-3.5 mr-1.5" />
              {t('buyer.action_matching')}
            </Button>
          </Link>
          <Link href="/marketplace">
            <Button variant="outline" size="sm" className="text-xs font-semibold h-9 border-border bg-card-bg">
              <Store className="w-3.5 h-3.5 mr-1.5" />
              {t('buyer.action_marketplace')}
            </Button>
          </Link>
        </div>
      </div>
      </Reveal>

      {/* WORKSPACE NAVIGATION TABS */}
      <div className="inline-flex bg-neutral-100 dark:bg-card-bg rounded-custom p-1 text-xs border border-border">
        <button
          onClick={() => setActiveTab('overview')}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-custom font-semibold transition-all ${
            activeTab === 'overview' 
              ? 'bg-card-bg text-foreground shadow-xs' 
              : 'text-neutral-500 hover:text-foreground'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5" />
          {t('buyer.tab_overview')}
        </button>
        <button
          onClick={() => setActiveTab('forecast')}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-custom font-semibold transition-all ${
            activeTab === 'forecast' 
              ? 'bg-card-bg text-foreground shadow-xs' 
              : 'text-neutral-500 hover:text-foreground'
          }`}
        >
          <TrendingUp className="w-3.5 h-3.5" />
          {t('buyer.tab_forecast')}
        </button>
        <button
          onClick={() => setActiveTab('logistics')}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-custom font-semibold transition-all ${
            activeTab === 'logistics' 
              ? 'bg-card-bg text-foreground shadow-xs' 
              : 'text-neutral-500 hover:text-foreground'
          }`}
        >
          <Route className="w-3.5 h-3.5" />
          {t('buyer.tab_logistics')}
        </button>
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-8">

          {/* KPI HIERARCHY (100% Calculated From Actual Shared Orders) */}
          <StaggerContainer className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            
            {/* KPI 1: Total Consignments */}
            <StaggerItem>
            <MotionCard className="border border-border bg-card-bg shadow-xs rounded-custom h-full">
              <CardHeader className="p-4 pb-2">
                <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">
                  {t('buyer.kpi_total_orders')}
                </CardDescription>
                <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                  {loading ? '—' : metrics.totalOrders}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <div className="flex items-center text-xs text-neutral-500">
                  <Package className="w-3.5 h-3.5 mr-1 text-forest-900 dark:text-[#8FBF2E]" />
                  <span>{metrics.activeOrders} active • {metrics.completedOrders} delivered</span>
                </div>
              </CardContent>
            </MotionCard>
            </StaggerItem>

            {/* KPI 2: Procured Volume */}
            <StaggerItem>
            <MotionCard className="border border-border bg-card-bg shadow-xs rounded-custom h-full">
              <CardHeader className="p-4 pb-2">
                <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">
                  {t('buyer.kpi_total_volume')}
                </CardDescription>
                <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                  {loading ? '—' : Object.entries(metrics.volumeByUnit).length > 0
                    ? Object.entries(metrics.volumeByUnit)
                      .map(([unit, quantity]) => `${quantity.toLocaleString()} ${unit}`)
                      .join(' · ')
                    : 'No item quantities recorded'}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <div className="flex items-center text-xs text-neutral-500 font-mono">
                  <Scale className="w-3.5 h-3.5 mr-1 text-forest-900 dark:text-[#8FBF2E]" />
                  <span>Quantities grouped by recorded unit</span>
                </div>
              </CardContent>
            </MotionCard>
            </StaggerItem>

            {/* KPI 3: Total Procurement Spend */}
            <StaggerItem>
            <MotionCard className="border border-border bg-card-bg shadow-xs rounded-custom h-full">
              <CardHeader className="p-4 pb-2">
                <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">
                  {t('buyer.kpi_total_spend')}
                </CardDescription>
                <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                  {loading ? '—' : `₹${metrics.totalSpendRupees.toLocaleString()}`}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <div className="flex items-center text-xs text-neutral-500">
                  <Users className="w-3.5 h-3.5 mr-1 text-neutral-400" />
                  <span>Across {metrics.supplierCount} producer accounts</span>
                </div>
              </CardContent>
            </MotionCard>
            </StaggerItem>

            {/* KPI 4: Intermediary Savings */}
            <StaggerItem>
            <MotionCard className="border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 shadow-xs rounded-custom h-full">
              <CardHeader className="p-4 pb-2">
                <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 font-semibold">
                  {t('buyer.kpi_savings')}
                </CardDescription>
                <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {loading ? '—' : metrics.savingsOrderCount > 0
                    ? `₹${metrics.totalIntermediarySavings.toLocaleString()}`
                    : 'Not recorded'}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <div className="flex items-center text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                  <span>
                    {metrics.savingsOrderCount > 0
                      ? `Recorded on ${metrics.savingsOrderCount} order${metrics.savingsOrderCount === 1 ? '' : 's'}`
                      : 'No stored savings values available'}
                  </span>
                </div>
              </CardContent>
            </MotionCard>
            </StaggerItem>
          </StaggerContainer>

          <section aria-labelledby="buyer-order-progress" className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h3 id="buyer-order-progress" className="text-sm font-bold uppercase tracking-wider text-neutral-500">
                  Order progress
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">Counts reflect your current saved orders.</p>
              </div>
              <Link href="/buyer/orders" className="text-xs font-semibold text-primary hover:underline">
                Review all orders
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
              {[
                { label: 'Awaiting supplier', count: workflowCounts.awaitingSupplier, color: 'text-amber-600 dark:text-amber-400' },
                { label: 'Preparing', count: workflowCounts.preparing, color: 'text-violet-600 dark:text-violet-400' },
                { label: 'Ready for pickup', count: workflowCounts.readyForPickup, color: 'text-sky-600 dark:text-sky-400' },
                { label: 'In transit', count: workflowCounts.inTransit, color: 'text-teal-600 dark:text-teal-400' },
                { label: 'Delivered', count: workflowCounts.delivered, color: 'text-emerald-600 dark:text-emerald-400' },
              ].map((item) => (
                <Link
                  key={item.label}
                  href={firstInTransitOrder && item.label === 'In transit'
                    ? `/buyer/orders/${firstInTransitOrder.id}`
                    : '/buyer/orders'}
                  className="rounded-lg border border-border bg-card-bg p-3 transition hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="block text-xs text-muted-foreground">{item.label}</span>
                  <span className={`mt-1 block text-2xl font-bold tabular-nums ${item.color}`}>
                    {loading ? '—' : item.count}
                  </span>
                </Link>
              ))}
            </div>
            {workflowCounts.inTransit > 0 && (
              <Alert type="info">
                Delivery confirmation is available in an order’s details. Confirm receipt only after the goods physically arrive.
              </Alert>
            )}
          </section>

          {/* QUICK ACTIONS GRID */}
          <div className="space-y-3">
            <h3 className="text-sm font-bold font-display uppercase tracking-wider text-neutral-500">
              {t('buyer.quick_actions')}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              
              {/* Action 1: Browse Marketplace */}
              <Link href="/marketplace" className="group block">
                <Card className="p-4 rounded-custom border border-border bg-card-bg hover:border-forest-900/50 dark:hover:border-[#8FBF2E]/50 transition-all shadow-xs h-full flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-8 h-8 rounded-custom bg-forest-900/10 dark:bg-emerald-950/60 text-forest-900 dark:text-[#8FBF2E] flex items-center justify-center">
                      <Store className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-bold text-sm text-foreground group-hover:text-forest-900 dark:group-hover:text-[#8FBF2E] transition-colors flex items-center gap-1">
                        {t('buyer.action_marketplace')}
                        <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                      </h4>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        {t('buyer.action_marketplace_desc')}
                      </p>
                    </div>
                  </div>
                </Card>
              </Link>

              {/* Action 2: Multi-Supplier Matcher */}
              <Link href="/buyer/matching" className="group block">
                <Card className="p-4 rounded-custom border border-border bg-card-bg hover:border-forest-900/50 dark:hover:border-[#8FBF2E]/50 transition-all shadow-xs h-full flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-8 h-8 rounded-custom bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-bold text-sm text-foreground group-hover:text-forest-900 dark:group-hover:text-[#8FBF2E] transition-colors flex items-center gap-1">
                        {t('buyer.action_matching')}
                        <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                      </h4>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        {t('buyer.action_matching_desc')}
                      </p>
                    </div>
                  </div>
                </Card>
              </Link>

              {/* Action 3: View Orders */}
              <Link href="/buyer/orders" className="group block">
                <Card className="p-4 rounded-custom border border-border bg-card-bg hover:border-forest-900/50 dark:hover:border-[#8FBF2E]/50 transition-all shadow-xs h-full flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-8 h-8 rounded-custom bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                      <Package className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-bold text-sm text-foreground group-hover:text-forest-900 dark:group-hover:text-[#8FBF2E] transition-colors flex items-center gap-1">
                        {t('buyer.action_orders')}
                        <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                      </h4>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        {t('buyer.action_orders_desc')}
                      </p>
                    </div>
                  </div>
                </Card>
              </Link>

              {/* Action 4: Optimize Route */}
              <Link href="/buyer/route" className="group block">
                <Card className="p-4 rounded-custom border border-border bg-card-bg hover:border-forest-900/50 dark:hover:border-[#8FBF2E]/50 transition-all shadow-xs h-full flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="w-8 h-8 rounded-custom bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                      <Route className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-bold text-sm text-foreground group-hover:text-forest-900 dark:group-hover:text-[#8FBF2E] transition-colors flex items-center gap-1">
                        {t('buyer.action_route')}
                        <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                      </h4>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        {t('buyer.action_route_desc')}
                      </p>
                    </div>
                  </div>
                </Card>
              </Link>
            </div>
          </div>

          {/* REAL PROCUREMENT ANALYTICS (Interactive Multi-Dimensional Procurement Visualizations) */}
          <div 
            className="grid grid-cols-1 lg:grid-cols-2 gap-6"
            onClick={(e) => {
              // Clicking outside interactive elements clears selection locks
              if (e.target === e.currentTarget) {
                setSelectedCommodity(null)
                setSelectedSupplier(null)
              }
            }}
          >
            
            {/* Chart 1: Volume / Value / Share by Commodity */}
            <Card className="border border-border bg-card-bg shadow-xs rounded-custom overflow-hidden transition-all duration-200">
              <CardHeader className="p-5 border-b border-border pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-sm font-bold font-display text-foreground">
                      {metricMode === 'volume' 
                        ? t('buyer.chart_volume_by_crop') 
                        : metricMode === 'value' 
                          ? 'Procurement Value by Commodity (₹)' 
                          : 'Allocation Share by Commodity (%)'}
                    </CardTitle>
                    {selectedCommodity && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                        <Lock className="w-2.5 h-2.5" /> Locked
                      </span>
                    )}
                  </div>
                  <CardDescription className="text-xs text-neutral-500">
                    {metricMode === 'volume' 
                      ? 'Recorded quantities grouped by unit' 
                      : metricMode === 'value' 
                        ? 'Direct farmgate procurement value allocated by commodity' 
                        : 'Proportional volume distribution across recorded orders'}
                  </CardDescription>
                </div>

                {/* Metric Controls Toggle */}
                <div className="flex items-center gap-1 self-start sm:self-auto bg-neutral-100 dark:bg-card-bg/80 p-0.5 rounded-lg border border-border">
                  {(['volume', 'value', 'share'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setMetricMode(mode)
                      }}
                      className={`px-2.5 py-1 text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider rounded-md transition-all ${
                        metricMode === mode
                          ? 'bg-card-bg text-forest-900 dark:text-[#8FBF2E] shadow-xs border border-border/80 font-bold'
                          : 'text-neutral-500 hover:text-foreground'
                      }`}
                    >
                      {mode === 'volume' ? 'Volume' : mode === 'value' ? 'Value' : 'Share'}
                    </button>
                  ))}
                </div>
              </CardHeader>

              <CardContent className="p-5">
                {loading || !mounted ? (
                  <div className="h-64 flex items-center justify-center">
                    <LoadingSpinner size="md" />
                  </div>
                ) : commodityChartData.length === 0 ? (
                  <div className="h-64 flex items-center justify-center text-xs text-muted-foreground">
                    No recorded order-item data is available yet.
                  </div>
                ) : (
                  <div 
                    className="relative w-full h-64 sm:h-72 flex flex-col justify-between pt-2 select-none"
                    onClick={() => setSelectedCommodity(null)}
                  >
                    {/* Background Subtle Reference Gridlines */}
                    <div className="absolute inset-x-0 top-3 bottom-8 flex flex-col justify-between pointer-events-none opacity-40 dark:opacity-20">
                      {[100, 75, 50, 25, 0].map((pct) => (
                        <div key={pct} className="w-full border-b border-dashed border-neutral-300 dark:border-neutral-300 flex items-center justify-between">
                          <span className="text-[9px] font-mono text-neutral-400 pl-1 -translate-y-2">
                            {metricMode === 'volume' 
                              ? Math.round((pct / 100) * Math.max(...commodityChartData.map(c => c.volume))).toLocaleString()
                              : metricMode === 'value'
                                ? `₹${Math.round((pct / 100) * Math.max(...commodityChartData.map(c => c.spend))).toLocaleString()}`
                                : `${pct}%`}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* Chart Bars Container */}
                    <div className="relative z-10 flex-1 flex items-end justify-around px-4 sm:px-8 pb-8 pt-4">
                      {commodityChartData.map((item, index) => {
                        const isHovered = hoveredCommodity === item.name
                        const isSelected = selectedCommodity === item.name
                        const isLinked = isCommodityLinkedToSupplier(item.name)
                        const isDimmed = (activeCommodity && activeCommodity !== item.name) || (!isLinked && activeSupplier !== null)
                        const isHighlighted = isSelected || isHovered || (activeSupplier !== null && isLinked)

                        const maxValue = metricMode === 'volume' 
                          ? Math.max(...commodityChartData.map(c => c.volume), 1)
                          : metricMode === 'value'
                            ? Math.max(...commodityChartData.map(c => c.spend), 1)
                            : 100

                        const currentValue = metricMode === 'volume' 
                          ? item.volume 
                          : metricMode === 'value' 
                            ? item.spend 
                            : item.volumeShare

                        const barHeightPct = Math.max(12, Math.min(100, (currentValue / maxValue) * 92))

                        return (
                          <div
                            key={item.name}
                            className="relative flex flex-col items-center group cursor-pointer"
                            onMouseEnter={() => setHoveredCommodity(item.name)}
                            onMouseLeave={() => setHoveredCommodity(null)}
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedCommodity(selectedCommodity === item.name ? null : item.name)
                            }}
                          >
                            {/* Value Label (Visible on Hover / Selection / Active) */}
                            <AnimatePresence>
                              {(isHighlighted || isHovered) && (
                                <motion.div
                                  initial={{ opacity: 0, y: 4, scale: 0.95 }}
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  exit={{ opacity: 0, y: 2, scale: 0.95 }}
                                  transition={{ duration: 0.15 }}
                                  className="absolute -top-7 px-2 py-0.5 rounded bg-neutral-900 dark:bg-card-bg text-white dark:text-foreground border border-neutral-700 dark:border-border text-[10px] font-mono font-bold shadow-lg z-30 whitespace-nowrap"
                                >
                                  {metricMode === 'volume'
                                    ? `${item.volume.toLocaleString()} ${item.unit}`
                                    : metricMode === 'value'
                                      ? `₹${item.spend.toLocaleString()}`
                                      : `${item.volumeShare.toFixed(1)}%`}
                                </motion.div>
                              )}
                            </AnimatePresence>

                            {/* Vertical Crosshair Guide on Hover */}
                            {isHovered && (
                              <div className="absolute inset-y-0 w-px border-l border-dashed border-emerald-500/50 -z-10 pointer-events-none" />
                            )}

                            {/* Bar Visual with Entrance Animation */}
                            <div className="relative w-16 sm:w-24 h-44 sm:h-48 flex items-end justify-center">
                              {/* Track Background */}
                              <div className="absolute inset-0 bg-neutral-100 dark:bg-neutral-100/30 rounded-t-lg" />
                              
                              {/* Animated Fill Bar */}
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                whileInView={{ height: `${barHeightPct}%`, opacity: 1 }}
                                viewport={{ once: true }}
                                transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1], delay: index * 0.1 }}
                                className={`w-full rounded-t-lg transition-all duration-200 relative overflow-hidden ${
                                  isHighlighted
                                    ? 'bg-gradient-to-t from-forest-900 to-emerald-600 dark:from-[#1B3826] dark:to-[#8FBF2E] shadow-md ring-2 ring-forest-900/30 dark:ring-[#8FBF2E]/40'
                                    : isDimmed
                                      ? 'bg-neutral-300 dark:bg-neutral-700/60 opacity-35'
                                      : 'bg-forest-900/85 dark:bg-[#8FBF2E]/85 hover:bg-forest-900 dark:hover:bg-[#8FBF2E]'
                                }`}
                              >
                                {/* Top Edge Gloss Accent */}
                                <div className="absolute top-0 inset-x-0 h-1 bg-white/30 dark:bg-white/40" />

                                {/* Linked Supplier Contribution Indicator if activeSupplier */}
                                {activeSupplier && isLinked && (
                                  <div className="absolute inset-x-0 bottom-0 bg-amber-400/30 border-t border-amber-300/40 text-[9px] font-mono text-center py-0.5 text-amber-200">
                                    Linked
                                  </div>
                                )}
                              </motion.div>
                            </div>

                            {/* X-Axis Label */}
                            <div className="mt-2 text-center">
                              <span className={`text-xs font-semibold block transition-colors ${
                                isHighlighted ? 'text-forest-900 dark:text-[#8FBF2E]' : isDimmed ? 'text-neutral-400' : 'text-foreground'
                              }`}>
                                {item.name}
                              </span>
                              <span className="text-[10px] font-mono text-neutral-500 block">
                                {item.suppliers.length} {item.suppliers.length === 1 ? 'Producer' : 'Producers'}
                              </span>
                            </div>

                            {/* Custom Dark Tooltip Overlay */}
                            <AnimatePresence>
                              {(isHovered || isSelected) && (
                                <motion.div
                                  initial={{ opacity: 0, y: 6, scale: 0.97 }}
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                                  transition={{ duration: 0.18, ease: 'easeOut' }}
                                  className="absolute bottom-20 z-40 w-64 max-w-[calc(100vw-2rem)] p-3.5 rounded-lg bg-neutral-900/95 dark:bg-card-bg/95 border border-neutral-700/70 dark:border-border text-neutral-100 dark:text-foreground shadow-2xl backdrop-blur-md text-xs pointer-events-none space-y-2"
                                >
                                  <div className="flex items-center justify-between border-b border-neutral-800 dark:border-border pb-1.5">
                                    <div className="flex items-center gap-1.5 font-bold text-foreground">
                                      <span className="text-white">{item.name}</span>
                                      <span className="text-[10px] font-normal text-neutral-400 px-1.5 py-0.2 rounded bg-neutral-800 dark:bg-neutral-100 border border-neutral-700 dark:border-border">
                                        {item.variety || 'Variety unavailable'}
                                      </span>
                                    </div>
                                    <span className="font-mono text-[10px] text-emerald-400 font-semibold">
                                      {item.volumeShare.toFixed(1)}% Share
                                    </span>
                                  </div>

                                  <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                                    <div>
                                      <span className="text-neutral-400 text-[9px] uppercase tracking-wider block">Total Volume</span>
                                      <strong className="text-white">{item.volume.toLocaleString()} {item.unit}</strong>
                                    </div>
                                    <div>
                                      <span className="text-neutral-400 text-[9px] uppercase tracking-wider block">Total Spend</span>
                                      <strong className="text-emerald-400">₹{item.spend.toLocaleString()}</strong>
                                    </div>
                                  </div>

                                  {/* Multi-Supplier Real Order Breakdown */}
                                  <div className="border-t border-neutral-800/80 dark:border-border pt-1.5 space-y-1">
                                    <span className="text-[9px] uppercase font-bold text-neutral-400 tracking-wider block">
                                      Supplier Contributions
                                    </span>
                                    {item.suppliers.map(s => (
                                      <div key={s.id} className="flex items-center justify-between text-[10px] font-mono text-neutral-300 dark:text-neutral-700">
                                        <span className="truncate max-w-[110px]">{s.name}</span>
                                        <span className="text-neutral-400">{s.volume} {item.unit} (₹{s.spend.toLocaleString()})</span>
                                      </div>
                                    ))}
                                  </div>

                                  <div className="flex items-center justify-between text-[10px] text-neutral-400 pt-0.5 border-t border-neutral-800/60 dark:border-border/60 font-mono">
                                    <span>Recorded average rate</span>
                                    <span className="text-white font-semibold">₹{item.avgRate.toFixed(2)}/{item.unit}</span>
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Chart 2: Spend by Supplier (Interactive Proportional Allocation Visualization) */}
            <Card className="border border-border bg-card-bg shadow-xs rounded-custom overflow-hidden transition-all duration-200">
              <CardHeader className="p-5 border-b border-border pb-3 flex flex-row items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-sm font-bold font-display text-foreground">
                      {t('buyer.chart_spend_by_supplier')}
                    </CardTitle>
                    {selectedSupplier && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                        <Lock className="w-2.5 h-2.5" /> Locked
                      </span>
                    )}
                  </div>
                  <CardDescription className="text-xs text-neutral-500">
                    Direct farmgate realization allocated per supplier
                  </CardDescription>
                </div>

                {/* Quiet Summary Header Element */}
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-100 dark:bg-card-bg/80 border border-border text-[11px] font-mono">
                  <span className="text-neutral-500 font-sans font-medium text-[10px] uppercase tracking-wider">Total</span>
                  <span className="font-bold text-foreground">₹{metrics.totalSpendRupees.toLocaleString()}</span>
                </div>
              </CardHeader>

              <CardContent className="p-5">
                {loading || !mounted ? (
                  <div className="h-64 flex items-center justify-center">
                    <LoadingSpinner size="md" />
                  </div>
                ) : supplierChartData.length === 0 ? (
                  <div className="h-64 flex items-center justify-center text-xs text-muted-foreground">
                    No recorded supplier allocations are available yet.
                  </div>
                ) : (
                  <div 
                    className="space-y-4 py-1 select-none"
                    onClick={() => setSelectedSupplier(null)}
                  >
                    {supplierChartData.map((supplier, index) => {
                      const isHovered = hoveredSupplier === supplier.name
                      const isSelected = selectedSupplier === supplier.name
                      const isLinked = isSupplierLinkedToCommodity(supplier.name)
                      const isDimmed = (activeSupplier && activeSupplier !== supplier.name) || (!isLinked && activeCommodity !== null)
                      const isHighlighted = isSelected || isHovered || (activeCommodity !== null && isLinked)

                      return (
                        <div
                          key={supplier.name}
                          onMouseEnter={() => setHoveredSupplier(supplier.name)}
                          onMouseLeave={() => setHoveredSupplier(null)}
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedSupplier(selectedSupplier === supplier.name ? null : supplier.name)
                          }}
                          className={`p-3.5 rounded-lg border transition-all duration-200 cursor-pointer ${
                            isHighlighted
                              ? 'border-forest-900/50 dark:border-[#8FBF2E]/60 bg-neutral-100/80 dark:bg-card-bg/70 shadow-xs'
                              : isDimmed
                                ? 'border-border/40 bg-card-bg opacity-35'
                                : 'border-border bg-card-bg hover:border-border/80'
                          }`}
                        >
                          {/* Supplier Header Row */}
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <div className="flex items-center gap-2">
                              <div className={`w-2.5 h-2.5 rounded-full transition-colors ${
                                index === 0 
                                  ? 'bg-forest-900 dark:bg-[#8FBF2E]' 
                                  : 'bg-emerald-600 dark:bg-emerald-400'
                              }`} />
                              <strong className="text-xs sm:text-sm font-semibold text-foreground">
                                {supplier.name}
                              </strong>
                              <span className="text-[10px] font-mono text-muted-foreground">
                                {supplier.unit}
                              </span>
                            </div>

                            <div className="flex items-center gap-3 text-right">
                              <span className="text-xs sm:text-sm font-bold font-mono text-foreground">
                                ₹{supplier.spend.toLocaleString()}
                              </span>
                              <span className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 min-w-[42px] text-right">
                                {supplier.spendShare.toFixed(1)}%
                              </span>
                            </div>
                          </div>

                          {/* Horizontal Proportional Fill Bar */}
                          <div className="w-full h-2.5 rounded-full bg-neutral-200 dark:bg-neutral-100/80 overflow-hidden relative">
                            <motion.div
                              initial={{ width: 0 }}
                              whileInView={{ width: `${supplier.spendShare}%` }}
                              viewport={{ once: true }}
                              transition={{ duration: 0.75, ease: [0.16, 1, 0.3, 1], delay: index * 0.12 }}
                              className={`h-full rounded-full transition-colors ${
                                index === 0
                                  ? 'bg-gradient-to-r from-forest-900 to-emerald-600 dark:from-[#1B3826] dark:to-[#8FBF2E]'
                                  : 'bg-gradient-to-r from-emerald-700 to-teal-500 dark:from-emerald-700 dark:to-emerald-400'
                              }`}
                            />
                          </div>

                          {/* Sub-Metadata Line */}
                          <div className="flex items-center justify-between text-[11px] font-mono text-neutral-500 dark:text-neutral-400 mt-2">
                            <span>
                              Allocated: <strong className="text-foreground">{supplier.volume.toLocaleString()} {supplier.unit}</strong> ({supplier.volumeShare.toFixed(1)}% of unit volume)
                            </span>
                            <span>
                              Average rate: <strong className="text-foreground">₹{supplier.avgRate.toFixed(2)}/{supplier.unit}</strong>
                            </span>
                          </div>

                          {/* Interactive Inspection Detail Card */}
                          <AnimatePresence>
                            {(isHovered || isSelected) && (
                              <motion.div
                                initial={{ opacity: 0, height: 0, marginTop: 0 }}
                                animate={{ opacity: 1, height: 'auto', marginTop: 10 }}
                                exit={{ opacity: 0, height: 0, marginTop: 0 }}
                                transition={{ duration: 0.18, ease: 'easeOut' }}
                                className="overflow-hidden border-t border-border/80 pt-2.5 text-[11px] grid grid-cols-1 sm:grid-cols-2 gap-2"
                              >
                                <div className="p-2 rounded bg-neutral-100 dark:bg-card-bg border border-border">
                                  <span className="text-[9px] uppercase font-bold text-neutral-400 tracking-wider block">Recorded quantity</span>
                                  <span className="font-mono text-foreground font-medium">{supplier.volume.toLocaleString()} {supplier.unit}</span>
                                </div>
                                <div className="p-2 rounded bg-neutral-100 dark:bg-card-bg border border-border">
                                  <span className="text-[9px] uppercase font-bold text-neutral-400 tracking-wider block">Recorded procurement amount</span>
                                  <span className="font-mono text-emerald-700 dark:text-emerald-400 font-bold">₹{supplier.spend.toLocaleString()}</span>
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      )
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* RECENT PROCUREMENT ORDERS TABLE (Shared with /buyer/orders) */}
          <Card className="border border-border bg-card-bg shadow-xs rounded-custom overflow-hidden">
            <CardHeader className="p-5 border-b border-border pb-4 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-base font-bold font-display text-foreground">
                  {t('buyer.recent_orders_title')}
                </CardTitle>
                <CardDescription className="text-xs text-neutral-500">
                  {t('buyer.recent_orders_sub')}
                </CardDescription>
              </div>
              <Link href="/buyer/orders">
                <Button variant="outline" size="sm" className="text-xs h-8 font-semibold border-border">
                  {t('buyer.view_all_orders')}
                  <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
                </Button>
              </Link>
            </CardHeader>
            <CardContent className="p-0">
              {loading ? (
                <div className="p-12 flex flex-col items-center justify-center">
                  <LoadingSpinner size="md" />
                  <span className="text-xs font-mono text-neutral-400 mt-2">Loading procurement orders...</span>
                </div>
              ) : orders.length === 0 ? (
                <div className="p-8 text-center text-xs text-muted-foreground">
                  <p>{t('buyer.empty_orders')}</p>
                  <Link href="/marketplace" className="mt-3 inline-flex">
                    <Button variant="outline" size="sm">{t('buyer.action_marketplace')}</Button>
                  </Link>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-neutral-100/70 dark:bg-card-bg/80 border-b border-border text-neutral-600 dark:text-neutral-400 uppercase tracking-wider font-bold text-[10px]">
                        <th className="py-3 px-4">{t('buyer.col_order_id')}</th>
                        <th className="py-3 px-4">{t('buyer.col_commodity')}</th>
                        <th className="py-3 px-4 font-mono">{t('buyer.col_qty')}</th>
                        <th className="py-3 px-4 font-mono">{t('buyer.col_amount')}</th>
                        <th className="py-3 px-4">{t('buyer.col_status')}</th>
                        <th className="py-3 px-4 text-right">{t('buyer.col_actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {orders.map((order) => {
                        const volumeByUnit = order.items.reduce<Record<string, number>>((totals, item) => {
                          totals[item.unit] = (totals[item.unit] || 0) + item.quantity
                          return totals
                        }, {})
                        const quantitySummary = Object.entries(volumeByUnit)
                          .map(([unit, quantity]) => `${quantity.toLocaleString()} ${unit}`)
                          .join(' + ')
                        const commodities = [...new Set(order.items
                          .map(item => item.product_name.trim())
                          .filter(Boolean))].join(', ') || 'Product details unavailable'
                        const supplierQuantities = new Map<string, {
                          name: string
                          unit: string
                          quantity: number
                        }>()
                        order.items.forEach(item => {
                          const supplierIdentity = item.farmer_id || item.farmer_name.trim() || item.id
                          const key = `${supplierIdentity}\u0000${item.unit}`
                          const existing = supplierQuantities.get(key)
                          if (existing) {
                            existing.quantity += item.quantity
                          } else {
                            supplierQuantities.set(key, {
                              name: item.farmer_name.trim() || 'Supplier details unavailable',
                              unit: item.unit,
                              quantity: item.quantity,
                            })
                          }
                        })
                        const suppliers = Array.from(supplierQuantities.values()).map(supplier => {
                          const unitQuantity = volumeByUnit[supplier.unit] || 0
                          const allocation = unitQuantity > 0 ? (supplier.quantity / unitQuantity) * 100 : 0
                          return `${supplier.name} (${supplier.quantity.toLocaleString()} ${supplier.unit}, ${allocation.toFixed(1)}%)`
                        }).join(' · ')
                        const statusVariant: 'primary' | 'success' | 'warning' | 'danger' =
                          order.status === 'delivered'
                            ? 'success'
                            : order.status === 'cancelled' || order.status === 'rejected'
                              ? 'danger'
                              : order.status === 'pending'
                                ? 'warning'
                                : 'primary'

                        return (
                          <tr key={order.id} className="hover:bg-neutral-50/50 dark:hover:bg-card-hover transition-colors">
                            {/* Order ID & Date */}
                            <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                              {order.order_reference || 'Reference unavailable'}
                              <span className="block text-[10px] font-normal text-neutral-400">
                                {new Date(order.created_at).toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' })}
                              </span>
                            </td>

                            {/* Commodity & Suppliers */}
                            <td className="py-3.5 px-4">
                              <strong className="text-foreground block">{commodities}</strong>
                              <span className="text-[11px] text-muted-foreground block truncate max-w-xs">{suppliers || 'No order items available'}</span>
                            </td>

                            {/* Total Quantity */}
                            <td className="py-3.5 px-4 font-mono font-semibold text-foreground">
                              {quantitySummary || '—'}
                            </td>

                            {/* Total Amount & Savings */}
                            <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                              ₹{order.total_amount.toLocaleString()}
                              {order.intermediary_savings !== null && order.intermediary_savings > 0 ? (
                                <span className="block text-[10px] font-normal text-emerald-600 dark:text-emerald-400">
                                  Saved ₹{order.intermediary_savings.toLocaleString()}
                                </span>
                              ) : null}
                            </td>

                            {/* Status */}
                            <td className="py-3.5 px-4">
                              <Badge variant={statusVariant} size="sm">
                                {formatOrderStatus(order.status)}
                              </Badge>
                            </td>

                            {/* Action Link */}
                            <td className="py-3.5 px-4 text-right">
                              <Link href={`/buyer/orders/${order.id}`}>
                                <Button variant="outline" size="sm" className="text-xs h-7 border-border font-semibold">
                                  {t('buyer.details')}
                                </Button>
                              </Link>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 2: DEMAND FORECASTING (Working AI Service) */}
      {activeTab === 'forecast' && (
        <DemandForecast />
      )}

      {/* TAB 3: LOGISTICS ROUTING (Working Milk-Run Route Optimizer) */}
      {activeTab === 'logistics' && (
        <RouteOptimization />
      )}
    </div>
  )
}