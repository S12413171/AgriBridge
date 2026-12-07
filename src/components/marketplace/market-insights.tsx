'use client'

import React, { useState } from 'react'
import { MarketPriceIntelligence } from './market-price-intelligence'
import Link from 'next/link'
import { Sparkles, Wheat, BarChart3, TrendingUp, CalendarDays } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAuth } from '@/hooks/useAuth'
import { roleDashboardPath } from '@/lib/auth/paths'

export function MarketInsights({ showDashboardReturn = false }: { showDashboardReturn?: boolean }) {
  const { t } = useLanguage()
  const { user, loading } = useAuth()
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const index = tabs.indexOf(event.target as HTMLButtonElement)
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    const nextTab = tabs[nextIndex]
    nextTab?.focus()
    const tabName = nextTab?.dataset.tab
    if (tabName === 'prices' || tabName === 'harvest' || tabName === 'demand') setActiveTab(tabName)
  }
  const [activeTab, setActiveTab] = useState<'prices' | 'harvest' | 'demand'>('prices')

  return (
    <div className="space-y-8" id="market-insights">
      {showDashboardReturn && <div className="flex flex-wrap items-center justify-between gap-3 rounded-custom border border-border bg-card-bg px-4 py-3"><p className="text-xs text-neutral-600 dark:text-neutral-400">Public agricultural market data and forecast estimates. Sign-in is not required.</p>{!loading && user && <Link className="text-xs font-semibold text-forest-900 underline-offset-4 hover:underline dark:text-[#8FBF2E]" href={roleDashboardPath(user.role)}>Return to {user.role === 'farmer' ? 'Farmer' : user.role === 'buyer' ? 'Buyer' : 'Admin'} Dashboard</Link>}</div>}
      {/* Area Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-border">
        <div className="space-y-1.5 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-forest-900/10 dark:bg-emerald-950/60 border border-forest-900/20 dark:border-emerald-800 text-xs font-semibold text-forest-900 dark:text-[#8FBF2E]">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Market Intelligence</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold font-display tracking-tight text-foreground">
            Market Insights
          </h2>
          <p className="text-xs sm:text-sm text-neutral-600 dark:text-neutral-400">
            Explore government observations, historical prices and clearly labeled forecast estimates.
          </p>
        </div>

        {/* Feature Tabs */}
        <div role="tablist" aria-label="Market insight topics" onKeyDown={handleTabKeyDown} className="flex items-center gap-1.5 p-1 rounded-custom bg-neutral-100 dark:bg-card-bg border border-border shrink-0">
          <button
            role="tab"
            data-tab="prices"
            tabIndex={activeTab === 'prices' ? 0 : -1}
            aria-selected={activeTab === 'prices'}
            aria-controls="market-insights-panel"
            id="market-insights-tab-prices"
            onClick={() => setActiveTab('prices')}
            className={`px-3.5 py-1.5 rounded-custom text-xs font-semibold transition-all ${
              activeTab === 'prices'
                ? 'bg-card-bg text-foreground shadow-xs'
                : 'text-neutral-600 dark:text-neutral-400 hover:text-foreground'
            }`}
          >
            <span className="inline-flex items-center gap-1.5"><TrendingUp className="h-3.5 w-3.5" />{t('insights.tab_prices') || 'Price Prediction'}</span>
          </button>
          <button
            role="tab"
            data-tab="harvest"
            tabIndex={activeTab === 'harvest' ? 0 : -1}
            aria-selected={activeTab === 'harvest'}
            aria-controls="market-insights-panel"
            id="market-insights-tab-harvest"
            onClick={() => setActiveTab('harvest')}
            className={`px-3.5 py-1.5 rounded-custom text-xs font-semibold transition-all ${
              activeTab === 'harvest'
                ? 'bg-card-bg text-foreground shadow-xs'
                : 'text-neutral-600 dark:text-neutral-400 hover:text-foreground'
            }`}
          >
            <span className="inline-flex items-center gap-1.5"><Wheat className="h-3.5 w-3.5" />{t('insights.tab_harvest') || 'Harvest Estimate'}</span>
          </button>
          <button
            role="tab"
            data-tab="demand"
            tabIndex={activeTab === 'demand' ? 0 : -1}
            aria-selected={activeTab === 'demand'}
            aria-controls="market-insights-panel"
            id="market-insights-tab-demand"
            onClick={() => setActiveTab('demand')}
            className={`px-3.5 py-1.5 rounded-custom text-xs font-semibold transition-all ${
              activeTab === 'demand'
                ? 'bg-card-bg text-foreground shadow-xs'
                : 'text-neutral-600 dark:text-neutral-400 hover:text-foreground'
            }`}
          >
            <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" />{t('insights.tab_demand') || 'Demand Forecast'}</span>
          </button>
        </div>
      </div>


      {/* TAB 1: PRICE PREDICTION */}
      <div id="market-insights-panel" role="tabpanel" aria-labelledby={`market-insights-tab-${activeTab}`}>
      {activeTab === 'prices' && <MarketPriceIntelligence />}
      {/* TAB 2: HARVEST ESTIMATE */}
      {activeTab === 'harvest' && (
        <div className="rounded-custom border border-border bg-card-bg p-6">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-custom border border-border bg-neutral-50 text-forest-700 dark:bg-card-hover dark:text-[#8FBF2E]"><Wheat className="h-5 w-5" /></span>
            <div><div className="mb-1 text-xs font-bold uppercase tracking-wide text-neutral-500">Status: Not available</div><h3 className="text-lg font-bold text-foreground">{t('insights.harvest.title')}</h3><p className="mt-2 max-w-2xl text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">Live field measurements are not connected. {t('insights.harvest.description')}</p></div>
          </div>
        </div>
      )}
      {/* TAB 3: DEMAND FORECAST */}
      {activeTab === 'demand' && (
        <div className="rounded-custom border border-border bg-card-bg p-6">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-custom border border-border bg-neutral-50 text-forest-700 dark:bg-card-hover dark:text-[#8FBF2E]"><BarChart3 className="h-5 w-5" /></span>
            <div><div className="mb-1 text-xs font-bold uppercase tracking-wide text-neutral-500">Status: Not available</div><h3 className="text-lg font-bold text-foreground">{t('insights.demand.title')}</h3><p className="mt-2 max-w-2xl text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">Demand intelligence is unavailable. {t('insights.demand.description')}</p></div>
          </div>
        </div>
      )}
      </div>
    </div>
  )
}
