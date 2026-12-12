import {
  callQualityService,
  QUALITY_CLASSES_TIMEOUT_MS,
  requireVerifiedFarmer,
} from '@/lib/quality/server'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET() {
  const denied = await requireVerifiedFarmer()
  if (denied) return denied
  return callQualityService('/api/quality/classes', undefined, undefined, QUALITY_CLASSES_TIMEOUT_MS)
}
