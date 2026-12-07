import { loadEnvConfig } from '@next/env'
import { synchronizeMarketPrices } from '../src/lib/market-prices/sync'
import { COMMODITIES } from '../src/lib/market-prices/agmarknet'

async function main() {
  loadEnvConfig(process.cwd())
  const dryRun = process.argv.includes('--dry-run')
  const diagnostics = process.argv.includes('--diagnostics')
  if (diagnostics && !dryRun) {
    console.error('--diagnostics is available only with --dry-run.')
    process.exitCode = 2
    return
  }
  const requested = process.argv.find((arg) => arg.startsWith('--commodity='))?.slice('--commodity='.length)
  const canonicalCommodity = requested ? COMMODITIES.find((name) => name.toLowerCase() === requested.toLowerCase()) : undefined
  if (requested && !canonicalCommodity) {
    console.error('Unsupported commodity.')
    process.exitCode = 2
    return
  }

  const report = await synchronizeMarketPrices({ dryRun, diagnostics, commodities: canonicalCommodity ? [canonicalCommodity] : undefined })
  console.log(JSON.stringify(report, null, 2))
  if (!report.successful) process.exitCode = 1
}

main().catch(() => {
  console.error('Market price synchronization failed.')
  process.exitCode = 1
})
