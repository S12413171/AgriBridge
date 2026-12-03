import type { TrustedRole } from '@/lib/auth/server'

export function roleDashboardPath(role: TrustedRole): string {
  if (role === 'farmer') return '/farmer/dashboard'
  if (role === 'admin') return '/admin/dashboard'
  return '/buyer/dashboard'
}

export function rolePostLoginPath(role: TrustedRole, requestedPath?: string | null): string {
  const dashboardPath = roleDashboardPath(role)
  const rolePrefix = `/${role}`
  if (!requestedPath || requestedPath.includes('\\') || requestedPath.includes('\0')) return dashboardPath
  try {
    const parsed = new URL(requestedPath, 'https://agribridge.invalid')
    if (parsed.origin !== 'https://agribridge.invalid') return dashboardPath

    if (role === 'buyer' && parsed.pathname === '/marketplace') {
      const productIds = parsed.searchParams.getAll('purchase')
      const quantities = parsed.searchParams.getAll('quantity')
      const productId = productIds[0]
      const quantity = quantities[0]
      if (
        productIds.length === 1
        && quantities.length === 1
        && productId
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId)
        && quantity
        && /^[1-9]\d*$/.test(quantity)
        && Number.isSafeInteger(Number(quantity))
      ) {
        return `/marketplace?purchase=${encodeURIComponent(productId)}&quantity=${quantity}`
      }
      return dashboardPath
    }

    if (parsed.pathname === rolePrefix || parsed.pathname.startsWith(`${rolePrefix}/`)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    }
  } catch {
    return dashboardPath
  }
  return dashboardPath
}
