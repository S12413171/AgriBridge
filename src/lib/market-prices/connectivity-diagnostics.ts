import { lookup } from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'
import {
  AGMARKNET_ENDPOINT,
  classifyAgmarknetError,
  classifyAgmarknetHttpStatus,
  isValidAgmarknetResponse,
  type AgmarknetFailureCategory,
} from './agmarknet'

const DNS_TIMEOUT_MS = 5000
const TLS_TIMEOUT_MS = 7000
const API_TIMEOUT_MS = 10000
const MAX_RESPONSE_BYTES = 64 * 1024

type Address = { address: string; family: number }
type DiagnosticStatus = 'succeeded' | 'failed' | 'not_available'
type ProbeResult = { status: DiagnosticStatus; category: string | null; duration_ms: number }

export type ConnectivityDiagnosticDependencies = {
  lookup?: (hostname: string) => Promise<Address[]>
  probeTls?: (hostname: string, family: 4 | 6, timeoutMs: number) => Promise<void>
  fetchImpl?: typeof fetch
  now?: () => number
}

class ResponseLimitError extends Error {
  constructor() {
    super('Response exceeded diagnostic size limit.')
    this.name = 'ResponseLimitError'
  }
}

function boundedTlsProbe(hostname: string, family: 4 | 6, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const connection = net.connect({ host: hostname, port: 443, family })
    let secureSocket: tls.TLSSocket | undefined
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      connection.removeListener('connect', onConnect)
      connection.removeListener('error', onError)
      secureSocket?.removeListener('secureConnect', onSecureConnect)
      secureSocket?.removeListener('error', onError)
      if (error) {
        secureSocket?.destroy()
        connection.destroy()
      } else {
        secureSocket?.end()
      }
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      const error = new Error('TLS connection timed out.')
      error.name = 'TimeoutError'
      connection.destroy(error)
      secureSocket?.destroy(error)
    }, timeoutMs)
    const onError = (error: Error) => finish(error)
    const onSecureConnect = () => finish()
    const onConnect = () => {
      secureSocket = tls.connect({ socket: connection, servername: hostname, rejectUnauthorized: true })
      secureSocket.once('secureConnect', onSecureConnect)
      secureSocket.once('error', onError)
    }
    connection.once('connect', onConnect)
    connection.once('error', onError)
  })
}

async function readBoundedBody(response: Response) {
  if (!response.body) throw new Error('Response body is missing.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new ResponseLimitError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

function probeResult(status: DiagnosticStatus, category: string | null, startedAt: number, now: () => number): ProbeResult {
  return { status, category, duration_ms: Math.max(0, now() - startedAt) }
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message)
      error.name = 'TimeoutError'
      reject(error)
    }, timeoutMs)
  })
  return Promise.race([operation, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

export async function runAgmarknetConnectivityDiagnostics(
  apiKey: string,
  dependencies: ConnectivityDiagnosticDependencies = {},
) {
  const now = dependencies.now ?? Date.now
  const resolve = dependencies.lookup ?? ((hostname) => lookup(hostname, { all: true, verbatim: true }))
  const tlsProbe = dependencies.probeTls ?? boundedTlsProbe
  const fetchImpl = dependencies.fetchImpl ?? fetch
  const hostname = new URL(AGMARKNET_ENDPOINT).hostname

  const dnsStartedAt = now()
  let addresses: Address[] = []
  let dns: ProbeResult & { ipv4_count: number; ipv6_count: number }
  try {
    addresses = await withTimeout(resolve(hostname), DNS_TIMEOUT_MS, 'DNS lookup timed out.')
    dns = {
      ...probeResult('succeeded', null, dnsStartedAt, now),
      ipv4_count: addresses.filter((address) => address.family === 4).length,
      ipv6_count: addresses.filter((address) => address.family === 6).length,
    }
  } catch (error) {
    dns = {
      ...probeResult('failed', error instanceof Error && error.name === 'TimeoutError'
        ? 'dns_resolution_failure'
        : classifyAgmarknetError(error), dnsStartedAt, now),
      ipv4_count: 0,
      ipv6_count: 0,
    }
  }

  const probeFamily = async (family: 4 | 6): Promise<ProbeResult> => {
    if (dns.status === 'failed') {
      return { status: 'failed', category: dns.category, duration_ms: 0 }
    }
    const hasFamilyAddress = addresses.some((address) => address.family === family)
    if (!hasFamilyAddress) {
      return { status: 'not_available', category: family === 6 ? 'no_ipv6_address' : 'no_ipv4_address', duration_ms: 0 }
    }
    const startedAt = now()
    try {
      await withTimeout(tlsProbe(hostname, family, TLS_TIMEOUT_MS), TLS_TIMEOUT_MS, 'TLS connection timed out.')
      return probeResult('succeeded', null, startedAt, now)
    } catch (error) {
      return probeResult('failed', classifyAgmarknetError(error), startedAt, now)
    }
  }

  const [ipv4, ipv6] = await Promise.all([probeFamily(4), probeFamily(6)])
  let apiRequest: {
    status: number | null
    category: string | null
    duration_ms: number
    valid_response: boolean | null
  }
  if (!apiKey) {
    apiRequest = { status: null, category: 'missing_api_key', duration_ms: 0, valid_response: null }
  } else {
    const url = new URL(AGMARKNET_ENDPOINT)
    url.searchParams.set('api-key', apiKey)
    url.searchParams.set('format', 'json')
    url.searchParams.set('offset', '0')
    url.searchParams.set('limit', '1')
    url.searchParams.set('filters[state]', 'Maharashtra')
    url.searchParams.set('filters[commodity]', 'Tomato')
    const startedAt = now()
    let status: number | null = null
    let validResponse: boolean | null = null
    let category: string | null = null
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      })
      status = response.status
      if (!response.ok) {
        category = classifyAgmarknetHttpStatus(response.status)
        validResponse = false
      } else {
        try {
          const body = await readBoundedBody(response)
          let json: unknown = undefined
          try {
            json = JSON.parse(body)
          } catch {
            category = 'invalid_json'
            validResponse = false
          }
          if (category === null) {
            validResponse = isValidAgmarknetResponse(json)
            if (!validResponse) category = 'invalid_response'
          }
        } catch (error) {
          category = error instanceof ResponseLimitError
            ? 'invalid_response'
            : classifyAgmarknetError(error, 'response')
          validResponse = false
        }
      }
    } catch (error) {
      category = classifyAgmarknetError(error)
    }
    apiRequest = {
      status,
      category,
      duration_ms: Math.max(0, now() - startedAt),
      valid_response: validResponse,
    }
  }

  const apiSuccessful = apiRequest.status !== null && apiRequest.status >= 200 && apiRequest.status < 300
    && apiRequest.valid_response === true && apiRequest.category === null
  return {
    node_version: process.versions.node,
    dns,
    https: { ipv4, ipv6 },
    api_request: apiRequest,
    api_successful: apiSuccessful,
    successful: apiSuccessful && dns.status === 'succeeded' && ipv4.status === 'succeeded',
  }
}

export type { AgmarknetFailureCategory }
