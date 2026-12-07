import 'server-only'

export function validateMarketPriceWriteTarget(env: NodeJS.ProcessEnv = process.env) {
  const configuredUrl = env.NEXT_PUBLIC_SUPABASE_URL
  if (!configuredUrl) throw new Error('NEXT_PUBLIC_SUPABASE_URL is required for market price writes.')
  let url: URL
  try { url = new URL(configuredUrl) } catch { throw new Error('NEXT_PUBLIC_SUPABASE_URL is invalid.') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Supabase URL protocol is invalid.')
  const host = url.hostname.toLowerCase()
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
  if (local) return { local: true, projectRef: null }
  if (url.protocol !== 'https:') throw new Error('Hosted Supabase URLs must use HTTPS.')
  const match = /^([a-z0-9]+)\.supabase\.co$/.exec(host)
  const expectedRef = env.SUPABASE_EXPECTED_PROJECT_REF?.trim()
  if (!match || !expectedRef || match[1] !== expectedRef) throw new Error('Supabase project reference does not match SUPABASE_EXPECTED_PROJECT_REF.')
  if (env.AGMARKNET_ALLOW_HOSTED_WRITES !== 'true') throw new Error('Hosted market price writes are disabled. Set AGMARKNET_ALLOW_HOSTED_WRITES=true only for the approved project.')
  return { local: false, projectRef: match[1] }
}
