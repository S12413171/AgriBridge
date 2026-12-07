import { loadEnvConfig } from '@next/env'
import { validateMarketPriceWriteTarget } from '../src/lib/market-prices/hosted-safety'

async function main() {
  loadEnvConfig(process.cwd())
  const target = validateMarketPriceWriteTarget()
  console.log(target.local ? 'AGMARKNET target validated: local Supabase.' : `AGMARKNET target validated for project ${target.projectRef}.`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'AGMARKNET target validation failed.')
  process.exitCode = 1
})
