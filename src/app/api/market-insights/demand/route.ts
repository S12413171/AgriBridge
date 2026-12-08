import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkPublicRateLimit } from '@/lib/market-prices/public-access'
import { createPublicDataClient } from '@/lib/supabase/public-server'
import { parseMarketDemandReport } from '@/lib/market-insights/demand'
import { marketDemandWindow } from '@/lib/market-insights/demand-window'

export const dynamic = 'force-dynamic'

const querySchema = z.object({
  period: z.enum(['30', '90', '365']).default('90'),
}).strict()

function todayInIndia() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}-${parts.find(part => part.type === 'day')?.value}`
}

export async function GET(request: NextRequest) {
  const limited = checkPublicRateLimit(request, 'read')
  if (limited) return limited

  const entries = [...request.nextUrl.searchParams.entries()]
  if (entries.some(([key]) => key !== 'period') || new Set(entries.map(([key]) => key)).size !== entries.length) {
    return NextResponse.json({ error: 'Invalid demand reporting period.' }, { status: 400 })
  }
  const parsed = querySchema.safeParse(Object.fromEntries(entries))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid demand reporting period.' }, { status: 400 })

  const { from, to } = marketDemandWindow(todayInIndia(), parsed.data.period)

  try {
    const supabase = createPublicDataClient()
    const { data, error } = await supabase.rpc('get_public_market_demand', {
      p_from: from,
      p_to: to,
    })
    if (error) {
      console.error('Public marketplace demand lookup failed.', { code: error.code })
      if (error.code === 'PGRST202' || error.code === '42883') {
        return NextResponse.json({
          error: 'Marketplace demand analytics require owner approval and application of Supabase migration 026.',
          code: 'migration_required',
        }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
      }
      return NextResponse.json({ error: 'Marketplace demand records are temporarily unavailable.', code: 'unavailable' }, { status: 503 })
    }

    const report = parseMarketDemandReport(data)
    if (!report || report.reporting_period.from_date !== from || report.reporting_period.to_date !== to) {
      console.error('Public marketplace demand lookup returned an invalid aggregate response.')
      return NextResponse.json({ error: 'Marketplace demand response could not be validated.', code: 'invalid_response' }, { status: 502 })
    }
    const body = JSON.stringify(report)
    if (new TextEncoder().encode(body).byteLength > 512_000) {
      return NextResponse.json({ error: 'Marketplace demand response exceeded the allowed size.' }, { status: 502 })
    }
    return new NextResponse(body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store, max-age=0' },
    })
  } catch (error) {
    console.error('Public marketplace demand lookup failed.', {
      category: error instanceof TypeError ? 'network' : 'unknown',
    })
    return NextResponse.json({ error: 'Marketplace demand records are temporarily unavailable.', code: 'unavailable' }, { status: 503 })
  }
}
