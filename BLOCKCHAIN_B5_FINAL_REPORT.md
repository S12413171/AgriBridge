# AgriBridge Blockchain B5 Final Report

## Readiness summary

B5 worker reliability and scheduler preparation are implemented and locally validated. The scheduler is committed as a disabled-by-default GitHub Actions workflow. No hosted worker or scheduled run was activated, and no hosted database, transaction, contract, credential or UI was changed.

## Signer lease findings

The exact cause of the previously observed `SIGNER_LOCK_BUSY` cannot be established from the available observations alone; transaction/RPC error logs from that run were not available.

The worker and migration code show the specific path consistent with the lease remaining until expiration: after an `anchorEvent` call has an uncertain outcome, or after a broadcast succeeds but outbox persistence fails, the worker deliberately retains its signer lease. This avoids submitting a duplicate while an accepted transaction may still be pending. The worker currently uses the database-supported 600-second upper bound for this ambiguity window. Later events in the same claimed batch then encounter `SIGNER_LOCK_BUSY` if processing continues.

The existing database lease operations already:

- Acquire atomically by signer address and replace a lease only after expiry.
- Release only when both signer address and lease ID match.
- Prevent a stale owner from releasing a newer lease.
- Allow claims to be recovered after their lease expires.

Migrations 001–020 were not modified. The new tests exercise correct owner-only release and serialized submissions with an isolated lease repository; no hosted lease state was touched.

## Changes implemented

- Added bounded, exponential-backoff retries for explicitly transient **read-only** chain RPC calls. Permanent contract/integrity errors are not retried. Transaction broadcast calls are never automatically retried.
- Applied the read retry wrapper to startup chain/contract checks and worker reconciliation reads.
- Preserved existing reconciliation for transactions already submitted, and existing confirmed-state preservation during temporary RPC outages.
- Kept the signer lease on uncertain transaction submission or persistence outcomes; added safe diagnostic logging containing only event ID and error code.
- Stop the current batch after an event is deferred for retry. This avoids generating a cascade of signer-busy errors or continuing chain work while the RPC/database is transiently unhealthy. Healthy batches continue processing serially.
- Added one periodic GitHub Actions workflow with a five-minute schedule, single-run concurrency guard, three-minute job ceiling, batch size 5 and 60-second worker deadline. Job execution requires the explicit repository variable `TRACEABILITY_WORKER_ENABLED == 'true'`; when unset or false the job is skipped.
- No dependencies or database migrations were added.

## Files created

- `.github/workflows/traceability-worker.yml`
- `scripts/blockchain-worker-scheduler.test.mjs`
- `BLOCKCHAIN_B5_FINAL_REPORT.md`

## Files modified

- `blockchain/src/outbox-worker.ts`
- `blockchain/scripts/process-outbox.ts`
- `blockchain/test/outbox-worker.test.ts`
- `package.json`

## Validation results

- `npm test` from `blockchain/`
  - 23 passed; 1 optional PostgreSQL integration test skipped because its explicit local integration environment was not enabled.
  - Includes local Hardhat tests for interrupted broadcast persistence recovery, duplicate prevention, transient RPC recovery, confirmed-event preservation, five-event serial batches, concurrent submissions and stale lease ownership.
- `npx tsc --noEmit` from `blockchain/`
  - Passed.
- `npx tsc --noEmit` from repository root
  - Passed.
- `npm run lint -- 'blockchain/src/outbox-worker.ts' 'blockchain/scripts/process-outbox.ts' 'blockchain/test/outbox-worker.test.ts' 'scripts/blockchain-worker-scheduler.test.mjs'`
  - Passed.
- `npm run test:traceability-scheduler` from repository root
  - 3 passed; verifies disabled-by-default gating, non-overlapping runs, bounded execution and server-side secret references.
- `npm run build` from repository root
  - Passed; Next.js production build and TypeScript phase succeeded.

No hosted lifecycle replay, transaction, database mutation, contract operation or evidence-hash verification was performed.

## Scheduler configuration and activation

The workflow is `.github/workflows/traceability-worker.yml`. GitHub scheduled workflows execute from the repository's default branch. The workflow currently skips its job unless the repository variable below is explicitly enabled.

Before activation, the owner must:

1. Review and merge the workflow to the default branch.
2. Add the following repository Actions secrets, using the existing approved B3 values; do not copy credentials into files:
   - `TRACEABILITY_RPC_URL`
   - `TRACEABILITY_SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `TRACEABILITY_SIGNER_PRIVATE_KEY`
   - `TRACEABILITY_REFERENCE_HMAC_KEY`
   - `TRACEABILITY_TESTNET_HOSTED_ACTIVATION`
   - `TRACEABILITY_CONTRACT_ADDRESS`
   - `TRACEABILITY_DEPLOYMENT_BLOCK`
3. Confirm the configured URL, signer, HMAC value, contract, deployment block and existing hosted-activation safeguard correspond to the approved Sepolia/Supabase project.
4. Only after explicit owner approval, set the repository Actions variable `TRACEABILITY_WORKER_ENABLED` to the exact string `true`. Remove or set it to `false` to disable scheduled and manual execution.
5. Observe the first approved run's outcome summary and confirm that the deployment's GitHub Actions usage/quota is acceptable.

The workflow passes credentials only as server-side runner environment variables. It does not expose them to the UI or run on pull requests. `workflow_dispatch` is subject to the same enablement gate. No secrets or enablement variable have been configured in this task.

## Remaining limitations and deployment prerequisites

- The original incident's exact RPC error and whether failure happened during broadcast or persistence are unavailable; therefore the precise historical trigger remains unproven.
- An uncertain broadcast continues to retain the signer lease until expiry by design. This is the safe choice without durable transaction-hash persistence; after recovery, deterministic event IDs and on-chain reconciliation prevent a second successful anchor.
- The PostgreSQL-backed lease/worker integration suite was not run because its isolated local PostgreSQL integration was not enabled. Existing authorized SQL lease functions were inspected but not modified.
- Before enabling automation, the deployment owner must provision the listed repository secrets and verify the GitHub-hosted runner can reach the approved HTTPS Sepolia RPC and Supabase project.

## Final module readiness

The worker code is ready for owner-reviewed deployment. Scheduler configuration is prepared and validated but **not activated**. Hosted automation is not ready to run until the owner completes the prerequisites and explicitly enables it.
