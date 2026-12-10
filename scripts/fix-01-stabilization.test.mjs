import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldRefreshAuthProfile } from '../src/lib/auth/session-events.ts'
import {
  clearUserDraft,
  clearUserDrafts,
  loadUserDraft,
  saveUserDraft,
} from '../src/lib/storage/user-drafts.ts'

class MemoryStorage {
  constructor() {
    this.values = new Map()
  }
  get length() {
    return this.values.size
  }
  key(index) {
    return [...this.values.keys()][index] ?? null
  }
  getItem(key) {
    return this.values.get(key) ?? null
  }
  setItem(key, value) {
    this.values.set(key, String(value))
  }
  removeItem(key) {
    this.values.delete(key)
  }
}

function isDraft(value) {
  return typeof value === 'object' && value !== null && typeof value.quantity === 'string'
}

test('Supabase token refresh preserves the current authenticated identity', () => {
  assert.equal(shouldRefreshAuthProfile('TOKEN_REFRESHED', 'farmer-1', 'farmer-1'), false)
  assert.equal(shouldRefreshAuthProfile('SIGNED_IN', 'farmer-1', 'farmer-1'), false)
  assert.equal(shouldRefreshAuthProfile('SIGNED_IN', null, 'farmer-1'), true)
  assert.equal(shouldRefreshAuthProfile('SIGNED_IN', 'farmer-1', 'buyer-1'), true)
  assert.equal(shouldRefreshAuthProfile('SIGNED_OUT', 'farmer-1', null), false)
})

test('versioned drafts restore only for the matching account and role', () => {
  globalThis.window = { localStorage: new MemoryStorage() }
  assert.equal(saveUserDraft('farmer-1', 'farmer', 'listing', { quantity: '500' }), true)
  assert.deepEqual(loadUserDraft('farmer-1', 'farmer', 'listing', isDraft), { quantity: '500' })
  assert.equal(loadUserDraft('farmer-1', 'buyer', 'listing', isDraft), null)
  assert.equal(loadUserDraft('farmer-2', 'farmer', 'listing', isDraft), null)
  clearUserDraft('farmer-1', 'farmer', 'listing')
  assert.equal(loadUserDraft('farmer-1', 'farmer', 'listing', isDraft), null)
})

test('logout clears every draft belonging to the signed-out account', () => {
  globalThis.window = { localStorage: new MemoryStorage() }
  saveUserDraft('farmer-1', 'farmer', 'listing', { quantity: '500' })
  saveUserDraft('farmer-1', 'farmer', 'procurement', { quantity: '100' })
  saveUserDraft('farmer-2', 'farmer', 'listing', { quantity: '900' })
  clearUserDrafts('farmer-1')
  assert.equal(loadUserDraft('farmer-1', 'farmer', 'listing', isDraft), null)
  assert.equal(loadUserDraft('farmer-1', 'farmer', 'procurement', isDraft), null)
  assert.deepEqual(loadUserDraft('farmer-2', 'farmer', 'listing', isDraft), { quantity: '900' })
})
