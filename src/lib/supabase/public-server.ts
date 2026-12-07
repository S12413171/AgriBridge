import 'server-only'

import { createClient as createSupabaseClient } from '@supabase/supabase-js'

type PublicDataClientOptions = {
  onUpstreamResponse?: (status: number) => void
}

export function createPublicDataClient(options: PublicDataClientOptions = {}) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new Error('Public Supabase configuration is incomplete.')
  return createSupabaseClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => {
        const timeout = AbortSignal.timeout(5_000)
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
        return fetch(input, { ...init, signal }).then(response => {
          options.onUpstreamResponse?.(response.status)
          return response
        })
      },
    },
  })
}
