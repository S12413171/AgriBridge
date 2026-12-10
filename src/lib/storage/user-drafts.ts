export const USER_DRAFT_VERSION = 1
const PREFIX = 'agribridge:user-draft:v1'
const MAX_DRAFT_BYTES = 64 * 1024

interface StoredUserDraft<T> {
  version: typeof USER_DRAFT_VERSION
  userId: string
  role: string
  draftId: string
  savedAt: string
  value: T
}

function keyFor(userId: string, role: string, draftId: string): string {
  return `${PREFIX}:${encodeURIComponent(role)}:${encodeURIComponent(userId)}:${draftId}`
}

export function loadUserDraft<T>(
  userId: string,
  role: string,
  draftId: string,
  validate: (value: unknown) => value is T,
): T | null {
  if (typeof window === 'undefined') return null
  const raw = window.localStorage.getItem(keyFor(userId, role, draftId))
  if (!raw || raw.length > MAX_DRAFT_BYTES) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredUserDraft<T>>
    if (parsed.version !== USER_DRAFT_VERSION
      || parsed.userId !== userId
      || parsed.role !== role
      || parsed.draftId !== draftId
      || typeof parsed.savedAt !== 'string'
      || !validate(parsed.value)) {
      return null
    }
    return parsed.value
  } catch {
    return null
  }
}

export function saveUserDraft<T>(
  userId: string,
  role: string,
  draftId: string,
  value: T,
): boolean {
  if (typeof window === 'undefined') return false
  const stored: StoredUserDraft<T> = {
    version: USER_DRAFT_VERSION,
    userId,
    role,
    draftId,
    savedAt: new Date().toISOString(),
    value,
  }
  const raw = JSON.stringify(stored)
  if (raw.length > MAX_DRAFT_BYTES) return false
  window.localStorage.setItem(keyFor(userId, role, draftId), raw)
  return true
}

export function clearUserDraft(userId: string, role: string, draftId: string): void {
  if (typeof window === 'undefined') return
  window.localStorage.removeItem(keyFor(userId, role, draftId))
}

export function clearUserDrafts(userId: string): void {
  if (typeof window === 'undefined') return
  const accountPrefix = `${PREFIX}:`
  const keysToRemove: string[] = []
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (key?.startsWith(accountPrefix) && key.includes(`:${encodeURIComponent(userId)}:`)) {
      keysToRemove.push(key)
    }
  }
  keysToRemove.forEach((key) => window.localStorage.removeItem(key))
}
