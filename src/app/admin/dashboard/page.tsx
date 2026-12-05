'use client'

import React, { useState, useEffect, useMemo, useCallback } from 'react'
import Link from 'next/link'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  Badge,
  Button,
  Alert,
  LoadingSpinner,
} from '@/components/ui'
import type { User as AdminUser, Farmer as AdminFarmer } from '@/lib/demo/admin'
import { Order, formatOrderStatus } from '@/types/orders'
import {
  ShieldCheck,
  Activity,
  RefreshCw,
  Play,
  Package,
  CheckCircle,
  XCircle,
  Layers,
  TrendingUp,
  AlertTriangle,
  Building2,
  Tractor,
  Users,
  Clock,
  Sparkles,
  Search,
  ExternalLink,
  Truck,
} from 'lucide-react'
import { motion, AnimatePresence } from 'motion/react'
import { Reveal, StaggerContainer, StaggerItem, MotionCard } from '@/components/motion'
import { useHydrated } from '@/hooks/useHydrated'
import { useLanguage } from '@/contexts/LanguageContext'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
} from 'recharts'
import { TraceabilityPanel } from '@/components/traceability/traceability-panel'

interface InventoryLot {
  product_id?: string
  farmer_id?: string
  product_name: string
  product_variety?: string
  available_quantity?: number
  unit: string
  price_per_unit: number
  category?: string
}

interface ActivityEvent {
  id: string
  type: 'order' | 'verification' | 'user' | 'system'
  message: string
  timestamp: string
}

export default function AdminDashboardPage() {
  const { t } = useLanguage()
  const demoToolsEnabled = process.env.NODE_ENV !== 'production'
    && process.env.NEXT_PUBLIC_AGRIBRIDGE_ENABLE_DEMOS === 'true'

  // Dynamic application state
  const [orders, setOrders] = useState<Order[]>([])
  const [inventory, setInventory] = useState<InventoryLot[]>([])
  const [users, setUsers] = useState<AdminUser[]>([])
  const [farmers, setFarmers] = useState<AdminFarmer[]>([])
  const [activities, setActivities] = useState<ActivityEvent[]>([])

  // UI state
  const [activeTab, setActiveTab] = useState<'overview' | 'orders' | 'registry' | 'verification' | 'activity'>('overview')
  const [orderStatusFilter, setOrderStatusFilter] = useState<string>('all')
  const [orderSearch, setOrderSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; type: 'success' | 'error' } | null>(null)
  const [isResetModalOpen, setIsResetModalOpen] = useState(false)
  const [traceOrderId, setTraceOrderId] = useState('')
  const isMounted = useHydrated()

  // Fetch real data from application endpoints
  const fetchPlatformData = useCallback(async () => {
    try {
      const [ordersResponse, inventoryResponse, verificationResponse] = await Promise.all([
        fetch('/api/orders'),
        fetch('/api/inventory'),
        fetch('/api/admin/verification'),
      ])
      if (!ordersResponse.ok || !inventoryResponse.ok || !verificationResponse.ok) {
        throw new Error('Failed to load admin platform data')
      }

      const [ordersRes, invRes, verificationRes] = await Promise.all([
        ordersResponse.json(),
        inventoryResponse.json(),
        verificationResponse.json(),
      ])

      if (Array.isArray(ordersRes)) {
        setOrders(ordersRes)
        setTraceOrderId(current => current || (
          typeof ordersRes[0]?.id === 'string' ? ordersRes[0].id : ''
        ))
      }
      if (Array.isArray(invRes)) {
        setInventory(invRes)
      }
      const loadedUsers: AdminUser[] = Array.isArray(verificationRes.users) ? verificationRes.users : []
      const loadedFarmers: AdminFarmer[] = Array.isArray(verificationRes.farmers) ? verificationRes.farmers : []
      setUsers(loadedUsers)
      setFarmers(loadedFarmers)

      // Build the activity feed only from persisted records returned by the API.
      const events: ActivityEvent[] = []
      if (Array.isArray(ordersRes)) {
        ordersRes.forEach(o => {
          if (typeof o.created_at !== 'string') return
          events.push({
            id: `act-order-${o.id}`,
            type: 'order',
            message: `Procurement order ${o.order_reference || 'Reference unavailable'} (${o.items?.length || 1} lots) placed by ${o.buyer_name || 'Unknown buyer'} for ₹${Number(o.total_amount || 0).toLocaleString()}`,
            timestamp: o.created_at,
          })
        })
      }
      loadedUsers.forEach(user => {
        if (typeof user.created_at !== 'string') return
        events.push({
          id: `act-user-${user.id}`,
          type: 'user',
          message: `Account ${user.email} registered as ${user.role}.`,
          timestamp: user.created_at,
        })
      })
      loadedFarmers.forEach(farmer => {
        if (typeof farmer.created_at !== 'string') return
        events.push({
          id: `act-verification-${farmer.id}`,
          type: 'verification',
          message: `Farmer profile ${farmer.name} is ${farmer.verification_status}.`,
          timestamp: farmer.created_at,
        })
      })
      events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      setActivities(events)
    } catch (err: unknown) {
      console.error('Failed to load admin platform data:', err)
      setFeedback({
        message: err instanceof Error ? err.message : 'Failed to connect to platform APIs',
        type: 'error'
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(fetchPlatformData)
  }, [fetchPlatformData])

  // 100% Calculated Operational Metrics (Constraint: ZERO fabricated metrics)
  const metrics = useMemo(() => {
    const totalOrders = orders.length
    const activeOrders = orders.filter(o =>
      ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped'].includes(o.status)
    ).length
    const ordersAwaitingAction = orders.filter(o => o.status === 'pending').length
    const ordersAwaitingInspection = orders.filter(o => o.status === 'ready_for_pickup').length
    const inTransitOrders = orders.filter(o => o.status === 'shipped').length
    const deliveredOrders = orders.filter(o => o.status === 'delivered').length
    const totalProcurementValue = orders.reduce((sum, o) => sum + (o.total_amount || 0), 0)
    const activeProduceLots = inventory.length
    const totalAvailableStock = inventory.reduce((sum, i) => sum + (i.available_quantity || 0), 0)
    const totalRegisteredProducers = farmers.length
    const totalRegisteredBuyers = users.filter(u => u.role === 'buyer').length
    const pendingVerifications = farmers.filter(f => f.verification_status === 'pending').length

    return {
      totalOrders,
      activeOrders,
      ordersAwaitingAction,
      ordersAwaitingInspection,
      inTransitOrders,
      deliveredOrders,
      totalProcurementValue,
      activeProduceLots,
      totalAvailableStock,
      totalRegisteredProducers,
      totalRegisteredBuyers,
      pendingVerifications,
    }
  }, [orders, inventory, farmers, users])

  // Real Order Status Distribution for Recharts & breakdown
  const statusDistribution = useMemo(() => {
    const stages: Array<{ status: Order['status']; labelKey: string; color: string }> = [
      { status: 'pending', labelKey: 'order_status.pending', color: '#d97706' },
      { status: 'confirmed', labelKey: 'order_status.confirmed', color: '#0d4a2e' },
      { status: 'processing', labelKey: 'order_status.processing', color: '#2563eb' },
      { status: 'ready_for_pickup', labelKey: 'order_status.ready_for_pickup', color: '#7c3aed' },
      { status: 'shipped', labelKey: 'order_status.shipped', color: '#0891b2' },
      { status: 'delivered', labelKey: 'order_status.delivered', color: '#10b981' },
      { status: 'cancelled', labelKey: 'order_status.cancelled', color: '#ef4444' },
    ]

    return stages.map(s => {
      const count = orders.filter(o => o.status === s.status).length
      return {
        status: s.status,
        name: formatOrderStatus(s.status),
        count,
        color: s.color,
      }
    })
  }, [orders])

  // Filtered orders for Platform Operations Table
  const filteredOrders = useMemo(() => {
    return orders.filter(o => {
      const matchesFilter = orderStatusFilter === 'all' ? true : o.status === orderStatusFilter
      const searchLower = orderSearch.toLowerCase()
      const matchesSearch = !orderSearch ||
        o.id.toLowerCase().includes(searchLower) ||
        (o.buyer_name && o.buyer_name.toLowerCase().includes(searchLower)) ||
        (o.items && o.items.some(i => i.product_name.toLowerCase().includes(searchLower) || i.farmer_name.toLowerCase().includes(searchLower)))
      return matchesFilter && matchesSearch
    })
  }, [orders, orderStatusFilter, orderSearch])

  // Producer verification action with real state updates
  const handleVerifyFarmer = async (farmerId: string, status: 'verified' | 'rejected') => {
    setActionLoading(true)
    try {
      const response = await fetch('/api/admin/verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject_type: 'farmer',
          subject_id: farmerId,
          status,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Failed to update verification')

      setFarmers(prev => prev.map(f =>
        f.id === farmerId ? { ...f, verification_status: status } : f
      ))
      const farmer = farmers.find(candidate => candidate.id === farmerId)
      if (farmer) {
        setUsers(prev => prev.map(user =>
          user.id === farmer.user_id ? { ...user, is_verified: status === 'verified' } : user
        ))
      }
      setFeedback({ message: t('admin.verification_updated'), type: 'success' })
      setTimeout(() => setFeedback(null), 4000)
    } catch (error) {
      setFeedback({
        message: error instanceof Error ? error.message : 'Failed to update verification',
        type: 'error',
      })
    } finally {
      setActionLoading(false)
    }
  }

  // Setup SIH 800kg Tomato Demo Scenario (Real working endpoint)
  const handleSetupSIHDemo = async () => {
    try {
      setActionLoading(true)
      const res = await fetch('/api/demo/sih-scenario', { method: 'POST' })
      if (!res.ok) throw new Error('Failed to set up SIH scenario')
      const data = await res.json()
      setFeedback({
        message: `${t('admin.sih_demo_success')} (Order reference: ${data.order?.order_reference || 'Reference unavailable'}, Farmgate Value: ₹19,100)`,
        type: 'success'
      })
      await fetchPlatformData()
    } catch (err: unknown) {
      console.error('Error setting up SIH demo:', err)
      setFeedback({
        message: err instanceof Error ? err.message : 'Error setting up SIH demo',
        type: 'error'
      })
    } finally {
      setActionLoading(false)
      setTimeout(() => setFeedback(null), 6000)
    }
  }

  // Reset Demo Platform Data (Real working endpoint)
  const handleResetDemo = async () => {
    try {
      setActionLoading(true)
      setIsResetModalOpen(false)
      const res = await fetch('/api/demo/reset', { method: 'POST' })
      if (!res.ok) throw new Error('Failed to reset demo data')
      setFeedback({
        message: t('admin.reset_success'),
        type: 'success'
      })
      await fetchPlatformData()
    } catch (err: unknown) {
      console.error('Error resetting demo data:', err)
      setFeedback({
        message: err instanceof Error ? err.message : 'Error resetting demo data',
        type: 'error'
      })
    } finally {
      setActionLoading(false)
      setTimeout(() => setFeedback(null), 6000)
    }
  }

  if (loading && orders.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] py-16">
        <LoadingSpinner size="lg" />
        <p className="mt-4 text-xs font-mono text-muted-foreground">{t('admin.processing')}</p>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      {/* Feedback Banner */}
      {feedback && (
        <Alert type={feedback.type} onClose={() => setFeedback(null)}>
          {feedback.message}
        </Alert>
      )}

      {/* 1. Admin Header & Governance Sub-Strip */}
      <Reveal>
        <div className="rounded-2xl border border-border bg-card-bg p-6 sm:p-8 shadow-xs relative overflow-hidden transition-colors">
          <div className="absolute top-0 right-0 w-80 h-80 bg-primary/5 dark:bg-primary/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
          
          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2.5 max-w-3xl">
              {/* Status Pills */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 dark:bg-primary-950/70 border border-primary/20 dark:border-primary-800 text-xs font-semibold text-primary dark:text-[#8FBF2E]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{t('admin.badge_role')}</span>
                </span>

                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 text-[11px] font-mono font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  <span>{t('admin.platform_health')}</span>
                </span>

              </div>

              <h1 className="text-2xl sm:text-3xl font-extrabold font-display tracking-tight text-foreground">
                {t('admin.title')}
              </h1>

              <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                {t('admin.subtitle')}
              </p>
            </div>

            {/* Working Governance Action Triggers */}
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <Link href="/admin/dispatch">
                <Button variant="primary" size="sm" className="text-xs h-9 px-3.5">
                  <Truck className="w-3.5 h-3.5 mr-1.5" />
                  Dispatch operations
                </Button>
              </Link>
              {demoToolsEnabled && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleSetupSIHDemo}
                    disabled={actionLoading}
                    className="border border-secondary/40 text-secondary hover:bg-secondary/10 dark:border-secondary/50 text-xs h-9 px-3.5"
                  >
                    <Play className="w-3.5 h-3.5 mr-1.5 text-secondary fill-secondary/20" />
                    {t('admin.btn_sih_demo')}
                  </Button>

                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => setIsResetModalOpen(true)}
                    disabled={actionLoading}
                    className="text-xs h-9 px-3.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${actionLoading ? 'animate-spin' : ''}`} />
                    {t('admin.btn_reset')}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </Reveal>

      {/* 2. Platform Operations Summary */}
      <StaggerContainer className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1: Gross Procurement Value */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('admin.stat_procurement_val')}
              </CardDescription>
              <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                ₹{metrics.totalProcurementValue.toLocaleString()}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-primary dark:text-[#8FBF2E] font-medium truncate">
                <TrendingUp className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{metrics.totalOrders} {t('admin.all_time_orders')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>

        {/* KPI 2: Active Pipeline Orders */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('admin.stat_active_orders')}
              </CardDescription>
              <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                {metrics.activeOrders}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-secondary font-medium truncate">
                <Clock className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{metrics.deliveredOrders} {t('admin.stat_delivered_orders')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>

        {/* KPI 3: Active Produce Lots */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('admin.stat_produce_lots')}
              </CardDescription>
              <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                {metrics.activeProduceLots}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center text-xs text-muted-foreground font-mono truncate">
                <Package className="w-3.5 h-3.5 mr-1 shrink-0" />
                <span>{metrics.totalAvailableStock.toLocaleString()} kg {t('admin.stat_available_stock')}</span>
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>

        {/* KPI 4: Registered Producers */}
        <StaggerItem>
          <MotionCard className="border border-border bg-card-bg shadow-xs h-full">
            <CardHeader className="pb-2">
              <CardDescription className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {t('admin.stat_farmers')}
              </CardDescription>
              <CardTitle className="text-2xl sm:text-3xl font-bold font-mono text-foreground mt-0.5">
                {metrics.totalRegisteredProducers}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="flex items-center truncate">
                  <Users className="w-3.5 h-3.5 mr-1 shrink-0" />
                  {metrics.totalRegisteredBuyers} {t('admin.stat_buyers_card')}
                </span>
                {metrics.pendingVerifications > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-warning/10 text-warning border border-warning/20 text-[10px] font-mono font-bold">
                    {metrics.pendingVerifications} {t('admin.pending_badge')}
                  </span>
                )}
              </div>
            </CardContent>
          </MotionCard>
        </StaggerItem>
      </StaggerContainer>

      {activeTab === 'overview' && (
        <section aria-labelledby="admin-attention-heading" className="rounded-xl border border-border bg-card-bg p-5 shadow-xs">
          <div className="mb-4">
            <h2 id="admin-attention-heading" className="text-base font-bold text-foreground">Needs attention</h2>
            <p className="mt-1 text-xs text-muted-foreground">Live counts from the orders and farmer records above.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <button
              type="button"
              onClick={() => setActiveTab('verification')}
              className="rounded-lg border border-border p-3 text-left transition hover:border-primary"
            >
              <span className="block text-2xl font-bold tabular-nums text-foreground">{metrics.pendingVerifications}</span>
              <span className="mt-1 block text-xs text-muted-foreground">Farmer profiles awaiting verification</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOrderStatusFilter('pending')
                setActiveTab('orders')
              }}
              className="rounded-lg border border-border p-3 text-left transition hover:border-primary"
            >
              <span className="block text-2xl font-bold tabular-nums text-foreground">{metrics.ordersAwaitingAction}</span>
              <span className="mt-1 block text-xs text-muted-foreground">Orders awaiting supplier confirmation</span>
            </button>
            <Link href="/admin/dispatch" className="rounded-lg border border-border p-3 transition hover:border-primary">
              <span className="block text-2xl font-bold tabular-nums text-foreground">{metrics.ordersAwaitingInspection}</span>
              <span className="mt-1 block text-xs text-muted-foreground">Ready for physical inspection and dispatch planning</span>
            </Link>
            <button
              type="button"
              onClick={() => {
                setOrderStatusFilter('shipped')
                setActiveTab('orders')
              }}
              className="rounded-lg border border-border p-3 text-left transition hover:border-primary"
            >
              <span className="block text-2xl font-bold tabular-nums text-foreground">{metrics.inTransitOrders}</span>
              <span className="mt-1 block text-xs text-muted-foreground">Dispatched orders in transit</span>
            </button>
          </div>
        </section>
      )}

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1.5 p-1 rounded-xl bg-neutral-100 dark:bg-card-bg border border-border overflow-x-auto">
        <button
          onClick={() => setActiveTab('overview')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'overview'
              ? 'bg-card-bg text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>{t('admin.tab_overview')}</span>
        </button>

        <button
          onClick={() => setActiveTab('orders')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'orders'
              ? 'bg-card-bg text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Package className="w-3.5 h-3.5" />
          <span>{t('admin.tab_orders')}</span>
          <span className="ml-1 px-1.5 py-0.2 rounded-full bg-neutral-200 dark:bg-neutral-100 text-[10px] font-mono">
            {orders.length}
          </span>
        </button>

        <button
          onClick={() => setActiveTab('registry')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'registry'
              ? 'bg-card-bg text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          <span>{t('admin.tab_registry')}</span>
        </button>

        <button
          onClick={() => setActiveTab('verification')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'verification'
              ? 'bg-card-bg text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>{t('admin.tab_verification')}</span>
          {metrics.pendingVerifications > 0 && (
            <span className="ml-1 px-1.5 py-0.2 rounded-full bg-warning/20 text-warning border border-warning/30 text-[10px] font-mono font-bold">
              {metrics.pendingVerifications}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveTab('activity')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'activity'
              ? 'bg-card-bg text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Activity className="w-3.5 h-3.5" />
          <span>{t('admin.tab_activity')}</span>
        </button>
      </div>

      {/* TAB 1: OPERATIONS OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-8">
          {/* 3. Order / Procurement Lifecycle Distribution */}
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="p-5 border-b border-border pb-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base font-bold font-display text-foreground">
                    {t('admin.order_dist')}
                  </CardTitle>
                  <CardDescription className="text-xs text-muted-foreground mt-0.5">
                    {t('admin.order_states_desc')}
                  </CardDescription>
                </div>
                <div className="text-xs font-mono text-muted-foreground">
                  {metrics.totalOrders} {t('orders.stat_total')}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-5">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                {/* Recharts Distribution Chart */}
                <div className="lg:col-span-7 h-56 w-full">
                  {isMounted ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={statusDistribution}
                        margin={{ top: 10, right: 10, left: -20, bottom: 20 }}
                      >
                        <XAxis
                          dataKey="name"
                          tick={{ fontSize: 10, fill: 'currentColor' }}
                          className="text-muted-foreground"
                          interval={0}
                          angle={-15}
                          textAnchor="end"
                        />
                        <YAxis
                          allowDecimals={false}
                          tick={{ fontSize: 10, fill: 'currentColor' }}
                          className="text-muted-foreground"
                        />
                        <Tooltip
                          cursor={{ fill: 'rgba(0,0,0,0.05)' }}
                          contentStyle={{
                            backgroundColor: 'var(--card-bg, #ffffff)',
                            borderColor: 'var(--border, #e5e7eb)',
                            borderRadius: '8px',
                            fontSize: '12px',
                            color: 'var(--foreground, #111827)',
                          }}
                        />
                        <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                          {statusDistribution.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-xs font-mono text-muted-foreground">
                      {t('common.loading')}
                    </div>
                  )}
                </div>

                {/* Legend & Breakdown Strip */}
                <div className="lg:col-span-5 space-y-2.5">
                  {statusDistribution.map(item => (
                    <div
                      key={item.status}
                      className="flex items-center justify-between p-2 rounded-lg bg-neutral-50/70 dark:bg-card-bg/50 border border-border text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="font-medium text-foreground">{item.name}</span>
                      </div>
                      <span className="font-mono font-bold text-foreground">
                        {item.count}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Demonstrated SIH 2026 Project Calculation Card (Strictly labeled per Constraint #9) */}
          {demoToolsEnabled && <Card className="border border-border bg-linear-to-br from-card-bg via-card-bg to-neutral-50/50 dark:to-neutral-900/30 shadow-xs">
            <CardHeader className="p-5 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-secondary" />
                <CardTitle className="text-base font-bold font-display text-foreground">
                  {t('admin.impact_title')}
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                {t('admin.impact_sub')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-4 rounded-xl bg-surface-elevated/70 dark:bg-card-bg/60 border border-border text-center">
                  <p className="text-2xl font-bold font-mono text-primary dark:text-[#8FBF2E] mb-1">
                    ₹19,100
                  </p>
                  <p className="text-xs text-muted-foreground">{t('admin.earnings')}</p>
                  <p className="text-[10px] font-mono text-neutral-500 mt-1">Ramesh (₹12.5k) + Suresh (₹6.6k)</p>
                </div>

                <div className="p-4 rounded-xl bg-surface-elevated/70 dark:bg-card-bg/60 border border-border text-center">
                  <p className="text-2xl font-bold font-mono text-secondary mb-1">
                    ₹2,865
                  </p>
                  <p className="text-xs text-muted-foreground">{t('admin.buyer_savings')}</p>
                  <p className="text-[10px] font-mono text-neutral-500 mt-1">15% vs traditional APMC</p>
                </div>

                <div className="p-4 rounded-xl bg-surface-elevated/70 dark:bg-card-bg/60 border border-border text-center">
                  <p className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mb-1">
                    ₹436
                  </p>
                  <p className="text-xs text-muted-foreground">{t('admin.logistics_savings')}</p>
                  <p className="text-[10px] font-mono text-neutral-500 mt-1">14% multi-stop route efficiency</p>
                </div>

                <div className="p-4 rounded-xl bg-surface-elevated/70 dark:bg-card-bg/60 border border-border text-center">
                  <p className="text-2xl font-bold font-mono text-foreground mb-1">
                    3
                  </p>
                  <p className="text-xs text-muted-foreground">{t('admin.intermediaries_avoided')}</p>
                  <p className="text-[10px] font-mono text-neutral-500 mt-1">Village agent + APMC broker + Wholesaler</p>
                </div>
              </div>
            </CardContent>
          </Card>}
        </div>
      )}

      {/* TAB 2: PLATFORM OPERATIONS TABLE */}
      {(activeTab === 'orders' || activeTab === 'overview') && (
        <Card className="border border-border bg-card-bg shadow-xs overflow-hidden">
          <CardHeader className="p-5 border-b border-border pb-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <CardTitle className="text-base font-bold font-display text-foreground">
                  {t('admin.tab_orders')}
                </CardTitle>
                <CardDescription className="text-xs text-muted-foreground mt-0.5">
                  Real-time operational records from the live procurement order pipeline
                </CardDescription>
              </div>

              {/* Filters & Search */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder={t('orders.search_placeholder')}
                    className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-border bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary w-40 sm:w-52"
                  />
                </div>

                <select
                  value={orderStatusFilter}
                  onChange={(e) => setOrderStatusFilter(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="all">{t('orders.filter_all')}</option>
                  <option value="pending">Pending</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="processing">Processing</option>
                  <option value="ready_for_pickup">Ready for Pickup</option>
                  <option value="shipped">Shipped</option>
                  <option value="delivered">Delivered</option>
                </select>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {filteredOrders.length === 0 ? (
              <div className="p-12 text-center text-xs text-muted-foreground font-mono">
                {t('admin.no_orders')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-neutral-100/70 dark:bg-card-bg/80 border-b border-border text-muted-foreground uppercase tracking-wider font-semibold text-[10px]">
                      <th className="py-3 px-4 font-mono">{t('admin.col_order_id')}</th>
                      <th className="py-3 px-4">{t('admin.col_commodity')}</th>
                      <th className="py-3 px-4">{t('admin.col_buyer')}</th>
                      <th className="py-3 px-4">{t('admin.col_producer')}</th>
                      <th className="py-3 px-4 font-mono">{t('admin.col_qty')}</th>
                      <th className="py-3 px-4 font-mono">{t('admin.col_val')}</th>
                      <th className="py-3 px-4">{t('admin.col_status')}</th>
                      <th className="py-3 px-4 text-right font-mono">{t('admin.col_updated')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredOrders.map(order => {
                      const totalWeight = order.items?.reduce((s, i) => s + i.quantity, 0) || 0
                      const producerNames = Array.from(new Set(order.items?.map(i => i.farmer_name) || [])).join(', ') || 'Assigned Producer'
                      const commodities = Array.from(new Set(order.items?.map(i => i.product_name) || [])).join(', ') || 'Produce'

                      return (
                        <tr key={order.id} className="hover:bg-neutral-50/50 dark:hover:bg-card-hover/40 transition-colors">
                          {/* Order ID */}
                          <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                            <Link
                              href={`/admin/orders/${order.id}`}
                              className="hover:text-primary transition inline-flex items-center gap-1"
                              title="Inspect Order Detail"
                            >
                              <span>{order.order_reference || 'Reference unavailable'}</span>
                              <ExternalLink className="w-3 h-3 opacity-50" />
                            </Link>
                          </td>

                          {/* Commodity */}
                          <td className="py-3.5 px-4 text-foreground font-medium">
                            {commodities}
                            {order.items && order.items.length > 1 && (
                              <span className="text-[10px] text-muted-foreground ml-1 font-mono">
                                ({order.items.length} lots)
                              </span>
                            )}
                          </td>

                          {/* Buyer */}
                          <td className="py-3.5 px-4 text-muted-foreground font-medium">
                            {order.buyer_name || 'Unknown buyer'}
                          </td>

                          {/* Fulfilling Producers */}
                          <td className="py-3.5 px-4 text-foreground text-[11px]">
                            {producerNames}
                          </td>

                          {/* Lot Qty */}
                          <td className="py-3.5 px-4 font-mono font-semibold text-foreground">
                            {totalWeight.toLocaleString()} kg
                          </td>

                          {/* Value */}
                          <td className="py-3.5 px-4 font-mono font-bold text-primary dark:text-[#8FBF2E]">
                            ₹{order.total_amount.toLocaleString()}
                          </td>

                          {/* Status Badge (Localized, never raw enum) */}
                          <td className="py-3.5 px-4">
                            <Badge
                              variant={
                                order.status === 'delivered' ? 'success' :
                                order.status === 'cancelled' ? 'danger' :
                                order.status === 'pending' ? 'warning' : 'info'
                              }
                              size="sm"
                            >
                              {formatOrderStatus(order.status)}
                            </Badge>
                          </td>

                          {/* Placed / Updated */}
                          <td className="py-3.5 px-4 text-right font-mono text-[11px] text-muted-foreground">
                            {new Date(order.created_at).toLocaleDateString()}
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
      )}

      {(activeTab === 'orders' || activeTab === 'overview') && (
        <Card className="border border-border bg-card-bg shadow-xs">
          <CardHeader className="border-b border-border p-5 pb-4">
            <CardTitle className="text-base font-bold text-foreground">Blockchain traceability monitoring</CardTitle>
            <CardDescription className="mt-0.5 text-xs text-muted-foreground">
              Authorized event records for a selected order. Aggregate totals are not inferred from this page.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5">
            {orders.length > 0 ? (
              <>
                <div className="mb-4 max-w-md">
                  <label htmlFor="traceability-order" className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                    Order
                  </label>
                  <select
                    id="traceability-order"
                    value={traceOrderId}
                    onChange={(event) => setTraceOrderId(event.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  >
                    {orders.map(order => (
                      <option key={order.id} value={order.id}>
                        {order.order_reference || order.id}
                      </option>
                    ))}
                  </select>
                </div>
                {traceOrderId && (
                  <TraceabilityPanel
                    orderId={traceOrderId}
                    title="Selected order events"
                    compact
                    allowFilters
                  />
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">No authorized orders are available for traceability inspection.</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 3: PRODUCER & BUYER REGISTRY */}
      {activeTab === 'registry' && (
        <div className="space-y-8">
          {/* Farmers / FPO Registry */}
          <Card className="border border-border bg-card-bg shadow-xs overflow-hidden">
            <CardHeader className="p-5 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Tractor className="w-4 h-4 text-primary" />
                <CardTitle className="text-base font-bold font-display text-foreground">
                  {t('admin.farmer_reg')}
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                {t('admin.farmer_reg_desc')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-neutral-100/70 dark:bg-card-bg/80 border-b border-border text-muted-foreground uppercase tracking-wider font-semibold text-[10px]">
                      <th className="py-3 px-4">{t('admin.col_farmer_name')}</th>
                      <th className="py-3 px-4">{t('admin.col_type')}</th>
                      <th className="py-3 px-4 font-mono">{t('admin.col_earnings')}</th>
                      <th className="py-3 px-4 font-mono">{t('admin.col_rating')}</th>
                      <th className="py-3 px-4 font-mono">{t('admin.col_orders')}</th>
                      <th className="py-3 px-4">{t('admin.col_verification')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {farmers.map(farmer => (
                      <tr key={farmer.id} className="hover:bg-neutral-50/50 dark:hover:bg-card-hover/40 transition-colors">
                        <td className="py-3.5 px-4 font-semibold text-foreground">
                          {farmer.name}
                          <span className="text-[10px] text-muted-foreground font-mono block">
                            Nashik Agri-Corridor • ID: {farmer.id}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge variant={farmer.type === 'fpo' ? 'primary' : 'default'} size="sm">
                            {farmer.type === 'fpo' ? 'FPO Producer' : 'Individual Farmer'}
                          </Badge>
                        </td>
                        <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                          ₹{farmer.total_earnings.toLocaleString()}
                        </td>
                        <td className="py-3.5 px-4 font-mono">
                          ⭐ {farmer.rating.toFixed(1)}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-muted-foreground">
                          {farmer.total_orders}
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge
                            variant={
                              farmer.verification_status === 'verified' ? 'success' :
                              farmer.verification_status === 'rejected' ? 'danger' : 'warning'
                            }
                            size="sm"
                          >
                            {farmer.verification_status === 'verified' ? t('admin.verified_badge') :
                             farmer.verification_status === 'rejected' ? t('admin.rejected_badge') :
                             t('admin.pending_badge')}
                          </Badge>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          {farmer.verification_status === 'pending' ? (
                            <div className="flex items-center justify-end gap-1.5">
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => handleVerifyFarmer(farmer.id, 'verified')}
                                className="text-[11px] h-7 px-2"
                              >
                                <CheckCircle className="w-3.5 h-3.5 mr-1" />
                                {t('admin.approve')}
                              </Button>
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => handleVerifyFarmer(farmer.id, 'rejected')}
                                className="text-[11px] h-7 px-2"
                              >
                                <XCircle className="w-3.5 h-3.5 mr-1" />
                                {t('admin.reject')}
                              </Button>
                            </div>
                          ) : (
                            <span className="text-[11px] font-mono text-muted-foreground">Active</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Institutional Buyers & Users Registry */}
          <Card className="border border-border bg-card-bg shadow-xs overflow-hidden">
            <CardHeader className="p-5 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-secondary" />
                <CardTitle className="text-base font-bold font-display text-foreground">
                  {t('admin.user_mgmt')}
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                {t('admin.user_mgmt_desc')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-neutral-100/70 dark:bg-card-bg/80 border-b border-border text-muted-foreground uppercase tracking-wider font-semibold text-[10px]">
                      <th className="py-3 px-4">{t('admin.col_email')}</th>
                      <th className="py-3 px-4">{t('admin.col_role')}</th>
                      <th className="py-3 px-4">{t('admin.col_verified')}</th>
                      <th className="py-3 px-4 font-mono">{t('admin.col_created')}</th>
                      <th className="py-3 px-4 text-right">{t('admin.col_actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {users.map(user => (
                      <tr key={user.id} className="hover:bg-neutral-50/50 dark:hover:bg-card-hover/40 transition-colors">
                        <td className="py-3.5 px-4 font-medium text-foreground font-mono">
                          {user.email}
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge variant={user.role === 'admin' ? 'primary' : 'info'} size="sm">
                            {user.role.toUpperCase()}
                          </Badge>
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge variant={user.is_verified ? 'success' : 'warning'} size="sm">
                            {user.is_verified ? 'Active & Verified' : 'Pending Verification'}
                          </Badge>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-muted-foreground">
                          {new Date(user.created_at).toLocaleDateString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 4: VERIFICATION QUEUE */}
      {activeTab === 'verification' && (
        <Card className="border border-border bg-card-bg shadow-xs">
          <CardHeader className="p-5 border-b border-border pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-primary" />
                <CardTitle className="text-base font-bold font-display text-foreground">
                  {t('admin.verification_queue_title')}
                </CardTitle>
              </div>
              <Badge variant="default" className="font-mono text-[10px]">
                Verification Operations
              </Badge>
            </div>
            <CardDescription className="text-xs text-muted-foreground">
              {t('admin.verification_queue_desc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5 space-y-4">
            {/* Prototype Governance Notice */}
            <div className="p-3.5 rounded-xl bg-surface-elevated/70 dark:bg-card-bg/60 border border-border flex items-start gap-2.5 text-xs text-muted-foreground leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
              <span>{t('admin.verification_demo_notice')}</span>
            </div>

            {farmers.filter(f => f.verification_status === 'pending').length === 0 ? (
              <div className="p-12 text-center text-xs text-muted-foreground font-mono">
                {t('admin.no_pending_verification')}
              </div>
            ) : (
              <div className="space-y-3">
                {farmers.filter(f => f.verification_status === 'pending').map(farmer => (
                  <div
                    key={farmer.id}
                    className="p-4 rounded-xl border border-warning/30 bg-warning/5 dark:bg-warning/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <strong className="text-foreground text-sm font-semibold">{farmer.name}</strong>
                        <Badge variant="warning" size="sm">{t('admin.pending_badge')}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Entity: {farmer.type === 'fpo' ? 'Farmer Producer Organisation' : 'Smallholder Individual Farmer'} • Niphad Agri-Cluster, Nashik
                      </p>
                      <p className="text-[11px] font-mono text-neutral-500">
                        Historical lots completed: {farmer.total_orders} • Trust Rating: ⭐ {farmer.rating.toFixed(1)}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleVerifyFarmer(farmer.id, 'verified')}
                        className="text-xs h-8 px-3"
                      >
                        <CheckCircle className="w-3.5 h-3.5 mr-1" />
                        {t('admin.farmer_verify')}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleVerifyFarmer(farmer.id, 'rejected')}
                        className="text-xs h-8 px-3"
                      >
                        <XCircle className="w-3.5 h-3.5 mr-1" />
                        {t('admin.farmer_reject')}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 5: AUDIT & ACTIVITY LOG */}
      {activeTab === 'activity' && (
        <Card className="border border-border bg-card-bg shadow-xs">
          <CardHeader className="p-5 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-primary" />
              <CardTitle className="text-base font-bold font-display text-foreground">
                {t('admin.activity_log')}
              </CardTitle>
            </div>
            <CardDescription className="text-xs text-muted-foreground">
              {t('admin.activity_log_desc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5">
            <div className="space-y-3">
              {activities.map(act => (
                <div
                  key={act.id}
                  className="flex items-start gap-3.5 p-3.5 rounded-xl bg-neutral-50/70 dark:bg-card-bg/50 border border-border hover:bg-neutral-100/50 dark:hover:bg-card-hover/40 transition-colors"
                >
                  <div
                    className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${
                      act.type === 'order' ? 'bg-primary' :
                      act.type === 'verification' ? 'bg-warning' :
                      act.type === 'user' ? 'bg-secondary' : 'bg-neutral-400'
                    }`}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-foreground leading-relaxed">
                      {act.message}
                    </p>
                    <p className="text-[10px] text-muted-foreground font-mono mt-1">
                      {new Date(act.timestamp).toLocaleString()}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Accessible Bilingual Confirmation Dialog for Demo Reset */}
      <AnimatePresence>
        {demoToolsEnabled && isResetModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-modal-title"
          >
            <motion.div 
              initial={{ opacity: 0, scale: 0.98, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, y: 8 }}
              transition={{ duration: 0.2 }}
              className="relative w-full max-w-md rounded-2xl border border-border bg-card-bg p-6 shadow-xl space-y-4"
            >
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-danger/10 text-danger border border-danger/20">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <h3 id="reset-modal-title" className="text-base font-bold text-foreground font-display">
                  {t('admin.modal_reset_title')}
                </h3>
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('admin.modal_reset_desc')}
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setIsResetModalOpen(false)}
                  className="text-xs h-9"
                >
                  {t('admin.modal_cancel')}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleResetDemo}
                  disabled={actionLoading}
                  className="text-xs h-9"
                >
                  {actionLoading ? <LoadingSpinner size="sm" /> : t('admin.modal_reset_confirm')}
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}