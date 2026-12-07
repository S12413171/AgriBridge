import { MarketInsights } from '@/components/marketplace/market-insights'

export default function MarketInsightsPage() {
  return (
    <section className="w-full bg-background px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1680px]">
        <MarketInsights showDashboardReturn />
      </div>
    </section>
  )
}
