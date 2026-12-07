import 'server-only'

export type MarketPriceLeaseStore = {
  acquire(owner: string, ttlSeconds: number): Promise<boolean>
  renew(owner: string, ttlSeconds: number): Promise<boolean>
  release(owner: string): Promise<boolean>
}

export class MarketPriceLeaseLostError extends Error {
  constructor() { super('Market price synchronization lease was lost.'); this.name = 'MarketPriceLeaseLostError' }
}

export async function withMarketPriceLease<T>(
  store: MarketPriceLeaseStore,
  owner: string,
  work: (assertOwned: () => void) => Promise<T>,
  options: { ttlSeconds?: number; heartbeatMs?: number } = {},
) {
  const ttlSeconds = options.ttlSeconds ?? 120, heartbeatMs = options.heartbeatMs ?? 30000
  if (!await store.acquire(owner, ttlSeconds)) throw new Error('Another AGMARKNET synchronization currently owns the database lease.')
  let lost: Error | null = null, renewing = false, renewal: Promise<void> | null = null
  const timer = setInterval(() => {
    if (renewing || lost) return
    renewing = true
    renewal = store.renew(owner, ttlSeconds).then((ok) => { if (!ok) lost = new MarketPriceLeaseLostError() })
      .catch(() => { lost = new MarketPriceLeaseLostError() })
      .finally(() => { renewing = false })
  }, heartbeatMs)
  timer.unref?.()
  const assertOwned = () => { if (lost) throw lost }
  let workError: unknown
  try {
    const result = await work(assertOwned)
    assertOwned()
    return result
  } catch (error) {
    workError = error
    throw error
  } finally {
    clearInterval(timer)
    if (renewal) await renewal
    try { await store.release(owner) }
    catch { if (workError === undefined) throw new Error('Unable to release the AGMARKNET synchronization lease.') }
  }
}
