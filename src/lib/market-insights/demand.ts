export type WeeklyDemandObservation = {
  period_start: string
  ordered_quantity: number
  coverage_complete: boolean
}

export type DemandBaseline = {
  eligible: boolean
  forecastQuantity: number | null
  completeWeeks: number
  reason: 'coverage_not_verified' | 'insufficient_history' | null
}

export type DemandCommodity = {
  commodity: string
  quantity_unit: string
  ordered_quantity: number
  completed_sales_quantity: number
  outstanding_demand_quantity: number
  order_count: number
  completed_order_count: number
  available_supply_quantity: number
  available_supply_count: number
  demand_to_supply_ratio: number | null
}

export type DemandHistoryRow = {
  commodity: string
  quantity_unit: string
  period_start: string
  period_end: string
  ordered_quantity: number
  completed_sales_quantity: number
  outstanding_demand_quantity: number
  order_count: number
  completed_order_count: number
  coverage_complete: boolean
}

export type MarketDemandReport = {
  reporting_period: { from_date: string; to_date: string }
  coverage: {
    verified_from: string | null
    first_observed_order_date: string | null
    last_observed_order_date: string | null
    eligible_order_count: number
    completed_order_count: number
    outstanding_order_count: number
  }
  commodities: DemandCommodity[]
  weekly_history: DemandHistoryRow[]
  monthly_history: DemandHistoryRow[]
}

const WEEK_MS = 7 * 86_400_000
export const MINIMUM_DEMAND_BASELINE_WEEKS = 8
const BASELINE_WINDOW_WEEKS = 4

function isCalendarDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function calculateDemandBaseline(
  observations: readonly WeeklyDemandObservation[],
  coverageVerifiedFrom: string | null,
): DemandBaseline {
  if (!coverageVerifiedFrom
    || !/^\d{4}-\d{2}-\d{2}$/.test(coverageVerifiedFrom)
    || !isCalendarDate(coverageVerifiedFrom)) {
    return { eligible: false, forecastQuantity: null, completeWeeks: 0, reason: 'coverage_not_verified' }
  }

  const valid = observations.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.period_start)
    && isCalendarDate(row.period_start)
    && row.period_start >= coverageVerifiedFrom
    && row.coverage_complete
    && Number.isFinite(row.ordered_quantity)
    && row.ordered_quantity >= 0)
  const countsByWeek = new Map<string, number>()
  for (const row of valid) countsByWeek.set(row.period_start, (countsByWeek.get(row.period_start) ?? 0) + 1)
  const complete = valid
    .filter(row => countsByWeek.get(row.period_start) === 1)
    .slice()
    .sort((a, b) => a.period_start.localeCompare(b.period_start))

  let consecutive = 0
  for (let index = complete.length - 1; index >= 0; index -= 1) {
    if (index < complete.length - 1) {
      const current = Date.parse(`${complete[index + 1].period_start}T00:00:00.000Z`)
      const previous = Date.parse(`${complete[index].period_start}T00:00:00.000Z`)
      if (current - previous !== WEEK_MS) break
    }
    consecutive += 1
  }

  if (consecutive < MINIMUM_DEMAND_BASELINE_WEEKS) {
    return { eligible: false, forecastQuantity: null, completeWeeks: consecutive, reason: 'insufficient_history' }
  }

  const recentWeeks = complete.slice(-BASELINE_WINDOW_WEEKS)
  const forecastQuantity = recentWeeks.reduce((sum, row) => sum + row.ordered_quantity, 0) / recentWeeks.length
  return {
    eligible: true,
    forecastQuantity: Math.round((forecastQuantity + Number.EPSILON) * 100) / 100,
    completeWeeks: consecutive,
    reason: null,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isDateOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && isCalendarDate(value))
}

function parseHistoryRows(value: unknown): DemandHistoryRow[] | null {
  if (!Array.isArray(value)) return null
  const rows: DemandHistoryRow[] = []
  for (const item of value) {
    if (!isRecord(item)
      || typeof item.commodity !== 'string'
      || typeof item.quantity_unit !== 'string'
      || typeof item.period_start !== 'string'
      || !isDateOrNull(item.period_start)
      || typeof item.period_end !== 'string'
      || !isDateOrNull(item.period_end)
      || !isCount(item.ordered_quantity)
      || !isCount(item.completed_sales_quantity)
      || !isCount(item.outstanding_demand_quantity)
      || !isCount(item.order_count)
      || !isCount(item.completed_order_count)
      || typeof item.coverage_complete !== 'boolean') return null
    rows.push({
      commodity: item.commodity,
      quantity_unit: item.quantity_unit,
      period_start: item.period_start,
      period_end: item.period_end,
      ordered_quantity: item.ordered_quantity,
      completed_sales_quantity: item.completed_sales_quantity,
      outstanding_demand_quantity: item.outstanding_demand_quantity,
      order_count: item.order_count,
      completed_order_count: item.completed_order_count,
      coverage_complete: item.coverage_complete,
    })
  }
  return rows
}

export function parseMarketDemandReport(value: unknown): MarketDemandReport | null {
  if (!isRecord(value) || !isRecord(value.reporting_period) || !isRecord(value.coverage)) return null
  const { reporting_period: period, coverage } = value
  if (!isDateOrNull(period.from_date) || !period.from_date
    || !isDateOrNull(period.to_date) || !period.to_date
    || period.from_date > period.to_date
    || !isDateOrNull(coverage.verified_from)
    || !isDateOrNull(coverage.first_observed_order_date)
    || !isDateOrNull(coverage.last_observed_order_date)
    || !isCount(coverage.eligible_order_count)
    || !isCount(coverage.completed_order_count)
    || !isCount(coverage.outstanding_order_count)
    || !Array.isArray(value.commodities)) return null

  const commodities: DemandCommodity[] = []
  for (const item of value.commodities) {
    if (!isRecord(item)
      || typeof item.commodity !== 'string'
      || typeof item.quantity_unit !== 'string'
      || !isCount(item.ordered_quantity)
      || !isCount(item.completed_sales_quantity)
      || !isCount(item.outstanding_demand_quantity)
      || !isCount(item.order_count)
      || !isCount(item.completed_order_count)
      || !isCount(item.available_supply_quantity)
      || !isCount(item.available_supply_count)
      || !(item.demand_to_supply_ratio === null || (typeof item.demand_to_supply_ratio === 'number'
        && Number.isFinite(item.demand_to_supply_ratio) && item.demand_to_supply_ratio >= 0))) return null
    commodities.push({
      commodity: item.commodity,
      quantity_unit: item.quantity_unit,
      ordered_quantity: item.ordered_quantity,
      completed_sales_quantity: item.completed_sales_quantity,
      outstanding_demand_quantity: item.outstanding_demand_quantity,
      order_count: item.order_count,
      completed_order_count: item.completed_order_count,
      available_supply_quantity: item.available_supply_quantity,
      available_supply_count: item.available_supply_count,
      demand_to_supply_ratio: item.demand_to_supply_ratio,
    })
  }

  const weeklyHistory = parseHistoryRows(value.weekly_history)
  const monthlyHistory = parseHistoryRows(value.monthly_history)
  if (!weeklyHistory || !monthlyHistory) return null
  return {
    reporting_period: { from_date: period.from_date, to_date: period.to_date },
    coverage: {
      verified_from: coverage.verified_from,
      first_observed_order_date: coverage.first_observed_order_date,
      last_observed_order_date: coverage.last_observed_order_date,
      eligible_order_count: coverage.eligible_order_count,
      completed_order_count: coverage.completed_order_count,
      outstanding_order_count: coverage.outstanding_order_count,
    },
    commodities,
    weekly_history: weeklyHistory,
    monthly_history: monthlyHistory,
  }
}
