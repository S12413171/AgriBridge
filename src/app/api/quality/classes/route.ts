import { callQualityService, requireVerifiedFarmer } from '@/lib/quality/server'

export const runtime = 'nodejs'

export async function GET() {
  const denied = await requireVerifiedFarmer()
  if (denied) return denied
  return callQualityService('/api/quality/classes')
}
