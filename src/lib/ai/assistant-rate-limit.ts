const windowMs = 60_000
const requestLimit = 8
const multimodalRequestLimit = 3
const maxTrackedUsers = 5_000
const requestsByUser = new Map<string, number[]>()
const multimodalRequestsByUser = new Map<string, number[]>()

export interface RateLimitResult {
  allowed: boolean
  retryAfterSeconds: number
}

export function consumeAssistantRequest(
  userId: string,
  now = Date.now(),
): RateLimitResult {
  if (!userId || !Number.isFinite(now)) {
    throw new Error('A trusted user identifier and finite clock value are required.')
  }
  const recent = (requestsByUser.get(userId) ?? []).filter((timestamp) => now - timestamp < windowMs)
  if (recent.length >= requestLimit) {
    requestsByUser.set(userId, recent)
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)),
    }
  }
  if (requestsByUser.size >= maxTrackedUsers && !requestsByUser.has(userId)) {
    for (const [key, timestamps] of requestsByUser) {
      if (!timestamps.some((timestamp) => now - timestamp < windowMs)) requestsByUser.delete(key)
    }
    if (requestsByUser.size >= maxTrackedUsers) {
      const oldest = requestsByUser.keys().next().value
      if (oldest) requestsByUser.delete(oldest)
    }
  }
  recent.push(now)
  requestsByUser.set(userId, recent)
  return { allowed: true, retryAfterSeconds: 0 }
}

export function consumeAssistantMultimodalRequest(
  userId: string,
  now = Date.now(),
): RateLimitResult {
  if (!userId || !Number.isFinite(now)) {
    throw new Error('A trusted user identifier and finite clock value are required.')
  }
  const recent = (multimodalRequestsByUser.get(userId) ?? [])
    .filter((timestamp) => now - timestamp < windowMs)
  if (recent.length >= multimodalRequestLimit) {
    multimodalRequestsByUser.set(userId, recent)
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)),
    }
  }
  if (multimodalRequestsByUser.size >= maxTrackedUsers && !multimodalRequestsByUser.has(userId)) {
    for (const [key, timestamps] of multimodalRequestsByUser) {
      if (!timestamps.some((timestamp) => now - timestamp < windowMs)) {
        multimodalRequestsByUser.delete(key)
      }
    }
    if (multimodalRequestsByUser.size >= maxTrackedUsers) {
      const oldest = multimodalRequestsByUser.keys().next().value
      if (oldest) multimodalRequestsByUser.delete(oldest)
    }
  }
  recent.push(now)
  multimodalRequestsByUser.set(userId, recent)
  return { allowed: true, retryAfterSeconds: 0 }
}

export function resetAssistantRateLimitForTests(): void {
  requestsByUser.clear()
  multimodalRequestsByUser.clear()
}
