import type { AuthChangeEvent } from '@supabase/supabase-js'

export function shouldRefreshAuthProfile(
  event: AuthChangeEvent,
  currentUserId: string | null,
  nextUserId: string | null,
): boolean {
  if (event === 'TOKEN_REFRESHED') return false
  if (event === 'SIGNED_OUT') return false
  if (!nextUserId) return false
  return event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION'
    ? currentUserId !== nextUserId
    : true
}
