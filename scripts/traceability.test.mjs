import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  getSepoliaExplorerUrl,
  isSafeProcessingError,
  isValidTransactionHash,
  sortBusinessChronology,
  traceabilityEventLabel,
  traceabilityStatusLabel,
} from '../src/lib/traceability.ts'

test('generates an Etherscan link only for Sepolia and a valid transaction hash', () => {
  const hash = `0x${'a'.repeat(64)}`
  assert.equal(getSepoliaExplorerUrl(hash, 11155111), `https://sepolia.etherscan.io/tx/${hash}`)
  assert.equal(getSepoliaExplorerUrl(hash, 1), null)
  assert.equal(getSepoliaExplorerUrl(`https://evil.example/${hash}`, 11155111), null)
  assert.equal(isValidTransactionHash(`0x${'b'.repeat(63)}`), false)
})

test('all five confirmed lifecycle events expose their own transaction link', () => {
  const lifecycleEvents = [
    'order_created',
    'supplier_allocation',
    'consignment_verified',
    'dispatch_confirmed',
    'delivery_confirmed',
  ].map((event_type, index) => ({
    event_type,
    status: 'confirmed',
    transaction_hash: `0x${String(index + 1).repeat(64)}`,
    chain_id: 11155111,
  }))

  const links = lifecycleEvents.map(event =>
    getSepoliaExplorerUrl(event.transaction_hash, event.chain_id),
  )

  assert.equal(links.length, 5)
  assert.equal(new Set(links).size, 5)
  assert.ok(links.every(link => link?.startsWith('https://sepolia.etherscan.io/tx/')))
})

test('buyer View Record targets the existing detail route with a document navigation', async () => {
  const [listPage, detailPage, apiRoute, traceabilityPanel] = await Promise.all([
    readFile(new URL('../src/app/buyer/orders/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/buyer/orders/[id]/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/orders/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/traceability/traceability-panel.tsx', import.meta.url), 'utf8'),
  ])
  assert.match(listPage, /href=\{`\/buyer\/orders\/\$\{encodeURIComponent\(order\.id\)\}`\}/)
  assert.match(detailPage, /<TraceabilityPanel[\s\S]*?orderId=\{order\.id\}/)
  assert.match(apiRoute, /query = query\.eq\('buyer_id', buyerId\)/)
  assert.match(traceabilityPanel, /View on Etherscan/)
})

test('uses understandable event and status labels', () => {
  assert.equal(traceabilityEventLabel('supplier_allocation'), 'Supplier allocation')
  assert.equal(traceabilityEventLabel('unknown_event'), 'unknown event')
  assert.equal(traceabilityStatusLabel('integrity_conflict'), 'Integrity conflict')
  assert.equal(traceabilityStatusLabel('confirmed'), 'Confirmed on blockchain')
})

test('sorts business chronology deterministically by timestamp and id', () => {
  const events = [
    { id: 'b', created_at: '2026-01-01T00:00:00Z' },
    { id: 'c', created_at: '2025-12-31T00:00:00Z' },
    { id: 'a', created_at: '2026-01-01T00:00:00Z' },
  ]
  const sorted = sortBusinessChronology(events)
  assert.deepEqual(sorted.map(event => event.id), ['c', 'a', 'b'])
})

test('accepts only safe processing error codes for display', () => {
  assert.equal(isSafeProcessingError('SIGNER_LOCK_BUSY'), true)
  assert.equal(isSafeProcessingError('TX_REVERTED'), true)
  assert.equal(isSafeProcessingError('database password=secret'), false)
  assert.equal(isSafeProcessingError(null), false)
})
