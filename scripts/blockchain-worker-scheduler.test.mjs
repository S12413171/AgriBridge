import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const workflowPath = new URL('../.github/workflows/traceability-worker.yml', import.meta.url)
const workerPath = new URL('../blockchain/scripts/process-outbox.ts', import.meta.url)

test('scheduled worker remains disabled until its explicit repository variable is enabled', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  assert.match(workflow, /vars\.TRACEABILITY_WORKER_ENABLED\s*==\s*'true'/)
  assert.match(workflow, /schedule:\s*\n\s+- cron:/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.doesNotMatch(workflow, /^\s+(push|pull_request):/m)
})

test('scheduler serializes runs, bounds work, and keeps credentials in server-side secrets', async () => {
  const workflow = await readFile(workflowPath, 'utf8')
  assert.match(workflow, /concurrency:[\s\S]*?cancel-in-progress: false/)
  assert.match(workflow, /timeout-minutes: 3/)
  assert.match(workflow, /TRACEABILITY_BATCH_SIZE: "5"/)
  assert.match(workflow, /TRACEABILITY_RUN_TIMEOUT_MS: "60000"/)
  assert.match(workflow, /TRACEABILITY_SIGNER_PRIVATE_KEY: \$\{\{ secrets\./)
  assert.match(workflow, /SUPABASE_SERVICE_ROLE_KEY: \$\{\{ secrets\./)
  assert.match(workflow, /TRACEABILITY_REFERENCE_HMAC_KEY: \$\{\{ secrets\./)
})

test('a transient or uncertain event stops the current claimed batch', async () => {
  const worker = await readFile(workerPath, 'utf8')
  assert.match(worker, /if \(outcome === "retry_scheduled"\) break/)
})
