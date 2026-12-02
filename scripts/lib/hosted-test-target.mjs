export const HOSTED_TEST_PROJECT_REF = 'btcfpfmiyuwqkxltimin'

const localHosts = new Set(['localhost', '127.0.0.1', '::1'])

function hostedTestingEnabled(env) {
  return env.SUPABASE_ALLOW_HOSTED_TESTING === 'true'
}

function expectedProjectMatches(env) {
  return env.SUPABASE_EXPECTED_PROJECT_REF === HOSTED_TEST_PROJECT_REF
}

function isLoopback(hostname) {
  return localHosts.has(hostname.replace(/^\[|\]$/g, '').toLowerCase())
}

function parseTargetUrl(value, label, { allowCredentials = false, allowSearch = false } = {}) {
  if (!value) {
    throw new Error(`${label} is required.`)
  }

  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${label} must be a valid URL.`)
  }

  if ((!allowCredentials && (url.username || url.password)) || (!allowSearch && url.search) || url.hash) {
    throw new Error(`${label} contains unsupported URL components.`)
  }

  return url
}

function validateHostedAuthorization(env) {
  if (!hostedTestingEnabled(env)) {
    throw new Error('Hosted testing is disabled; set SUPABASE_ALLOW_HOSTED_TESTING=true to opt in.')
  }
  if (!expectedProjectMatches(env)) {
    throw new Error('SUPABASE_EXPECTED_PROJECT_REF must match the approved hosted testing project.')
  }
}

export function validateSupabaseTestTarget(value, env = process.env) {
  const url = parseTargetUrl(value, 'Supabase URL')
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()

  if (isLoopback(hostname)) {
    if (hostedTestingEnabled(env) || env.SUPABASE_EXPECTED_PROJECT_REF) {
      throw new Error('Hosted-testing authorization variables are inconsistent with a local Supabase URL.')
    }
    return 'local'
  }

  validateHostedAuthorization(env)
  if (
    url.protocol !== 'https:'
    || hostname !== `${HOSTED_TEST_PROJECT_REF}.supabase.co`
    || url.port
    || url.pathname !== '/'
  ) {
    throw new Error('Supabase URL does not match the approved hosted testing project.')
  }

  return 'hosted-testing'
}

export function validateSupabaseDatabaseTarget(value, env = process.env) {
  const url = parseTargetUrl(value, 'SUPABASE_DB_URL', {
    allowCredentials: true,
    allowSearch: true,
  })
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const database = url.pathname.replace(/^\//, '')

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('SUPABASE_DB_URL must use a PostgreSQL connection scheme.')
  }
  if (!url.username || !url.password || !database) {
    throw new Error('SUPABASE_DB_URL must include a database, username, and password.')
  }
  for (const key of url.searchParams.keys()) {
    if (key !== 'sslmode') {
      throw new Error('SUPABASE_DB_URL contains an unsupported query parameter.')
    }
  }

  if (isLoopback(hostname)) {
    if (hostedTestingEnabled(env) || env.SUPABASE_EXPECTED_PROJECT_REF) {
      throw new Error('Hosted-testing authorization variables are inconsistent with a local database URL.')
    }
    return {
      host: hostname,
      port: url.port || '5432',
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database,
      sslmode: url.searchParams.get('sslmode') || 'prefer',
      target: 'local',
    }
  }

  validateHostedAuthorization(env)
  const user = decodeURIComponent(url.username)
  const directHost = hostname === `db.${HOSTED_TEST_PROJECT_REF}.supabase.co`
  const poolerHost = hostname.endsWith('.pooler.supabase.com')
    && user === `postgres.${HOSTED_TEST_PROJECT_REF}`
  const allowedPort = directHost
    ? !url.port || url.port === '5432'
    : !url.port || url.port === '5432' || url.port === '6543'

  if (
    (!directHost && !poolerHost)
    || !allowedPort
    || url.searchParams.get('sslmode') !== 'require'
    || database !== 'postgres'
  ) {
    throw new Error('SUPABASE_DB_URL does not securely match the approved hosted testing project.')
  }

  return {
    host: hostname,
    port: url.port || '5432',
    user,
    password: decodeURIComponent(url.password),
    database,
    sslmode: 'require',
    target: 'hosted-testing',
  }
}
