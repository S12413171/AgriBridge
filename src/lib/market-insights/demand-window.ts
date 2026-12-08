export type MarketDemandPeriod = '30' | '90' | '365'

const periodDays: Record<MarketDemandPeriod, number> = {
  '30': 30,
  '90': 90,
  '365': 365,
}

export function marketDemandWindow(today: string, period: MarketDemandPeriod) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today)
  if (!match) throw new RangeError('Invalid reporting date.')

  const [, yearText, monthText, dayText] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const todayDate = new Date(Date.UTC(year, month - 1, day))
  if (
    todayDate.getUTCFullYear() !== year ||
    todayDate.getUTCMonth() !== month - 1 ||
    todayDate.getUTCDate() !== day
  ) {
    throw new RangeError('Invalid reporting date.')
  }

  const toDate = new Date(Date.UTC(year, month - 1, 0))
  const fromDate = new Date(toDate)
  fromDate.setUTCDate(fromDate.getUTCDate() - periodDays[period] + 1)

  return {
    from: fromDate.toISOString().slice(0, 10),
    to: toDate.toISOString().slice(0, 10),
  }
}
