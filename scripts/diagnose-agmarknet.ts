import { loadEnvConfig } from '@next/env'
import { pathToFileURL } from 'node:url'
import { runAgmarknetConnectivityDiagnostics } from '../src/lib/market-prices/connectivity-diagnostics'

async function main() {
  loadEnvConfig(process.cwd())
  const apiKey = process.env.AGMARKNET_API_KEY ?? ''
  const report = await runAgmarknetConnectivityDiagnostics(apiKey)
  console.log(JSON.stringify(report, null, 2))
  if (!report.successful) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.log(JSON.stringify({ successful: false, error: 'diagnostic_execution_failed' }))
    process.exitCode = 1
  })
}
