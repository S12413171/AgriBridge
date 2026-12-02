export function areDemoToolsEnabled(): boolean {
  return process.env.NODE_ENV !== 'production'
    && process.env.NEXT_PUBLIC_AGRIBRIDGE_ENABLE_DEMOS === 'true'
}
