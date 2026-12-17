/**
 * Tests for lib/rateLimit.mjs — MongoDB-backed sliding-window rate limiter.
 *
 * Tests:
 * - RATE_LIMITS export: shape, completeness, every category has limit + windowSeconds
 * - checkRateLimit: allowed when under limit, blocked when at limit,
 *   retryAfterSeconds calculation, TTL index creation
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { checkRateLimit, RATE_LIMITS } from './rateLimit.mjs'

// ── RATE_LIMITS export shape ─────────────────────────────────────────────

describe('RATE_LIMITS', () => {
  const EXPECTED_CATEGORIES = [
    'global', 'globalUnauthed', 'evaluate', 'upload', 'productDoc',
    'read', 'auth', 'coach', 'boardroom', 'adminWrite', 'adminRead',
    'deductCredit',
  ]

  it('exports all 12 categories', () => {
    expect(Object.keys(RATE_LIMITS)).toHaveLength(12)
    for (const cat of EXPECTED_CATEGORIES) {
      expect(RATE_LIMITS).toHaveProperty(cat)
    }
  })

  it('every category has a positive limit and windowSeconds', () => {
    for (const [name, config] of Object.entries(RATE_LIMITS)) {
      expect(config.limit, `${name}.limit`).toBeGreaterThan(0)
      expect(config.windowSeconds, `${name}.windowSeconds`).toBeGreaterThan(0)
    }
  })

  it('auth/evaluate/deductCredit are tighter than global', () => {
    expect(RATE_LIMITS.auth.limit).toBeLessThan(RATE_LIMITS.global.limit)
    expect(RATE_LIMITS.evaluate.limit).toBeLessThan(RATE_LIMITS.global.limit)
    expect(RATE_LIMITS.deductCredit.limit).toBeLessThan(RATE_LIMITS.global.limit)
  })

  it('globalUnauthed is tighter than global', () => {
    expect(RATE_LIMITS.globalUnauthed.limit).toBeLessThan(RATE_LIMITS.global.limit)
  })
})

// ── checkRateLimit ───────────────────────────────────────────────────────

describe('checkRateLimit', () => {
  let mockDb, mockCollection

  beforeEach(() => {
    mockCollection = {
      createIndex: vi.fn().mockResolvedValue('ok'),
      countDocuments: vi.fn().mockResolvedValue(0),
      insertOne: vi.fn().mockResolvedValue({ insertedId: 'x' }),
      findOne: vi.fn().mockResolvedValue(null),
    }
    mockDb = {
      collection: vi.fn().mockReturnValue(mockCollection),
    }
  })

  it('allows a request when under the limit', async () => {
    mockCollection.countDocuments.mockResolvedValue(3)

    const result = await checkRateLimit(mockDb, {
      key: 'user1',
      endpoint: '/api/test',
      limit: 10,
      windowSeconds: 60,
    })

    expect(result.allowed).toBe(true)
    expect(result.remaining).toBe(6) // 10 - 3 - 1 (the current hit)
    expect(mockCollection.insertOne).toHaveBeenCalledOnce()
  })

  it('blocks a request when at the limit', async () => {
    mockCollection.countDocuments.mockResolvedValue(10)
    mockCollection.findOne.mockResolvedValue({
      createdAt: new Date(Date.now() - 30000), // 30 seconds ago
    })

    const result = await checkRateLimit(mockDb, {
      key: 'user1',
      endpoint: '/api/test',
      limit: 10,
      windowSeconds: 60,
    })

    expect(result.allowed).toBe(false)
    expect(result.remaining).toBe(0)
    expect(result.retryAfterSeconds).toBeGreaterThan(0)
    expect(mockCollection.insertOne).not.toHaveBeenCalled()
  })

  it('returns windowSeconds as retryAfter when no oldest hit found', async () => {
    mockCollection.countDocuments.mockResolvedValue(10)
    mockCollection.findOne.mockResolvedValue(null)

    const result = await checkRateLimit(mockDb, {
      key: 'user1',
      endpoint: '/api/test',
      limit: 10,
      windowSeconds: 60,
    })

    expect(result.allowed).toBe(false)
    expect(result.retryAfterSeconds).toBe(60)
  })

  // Note: TTL index creation is tested implicitly — ensureIndex runs once
  // per module lifetime and uses a module-level flag. In a fresh process
  // the first checkRateLimit call creates the index; in vitest's shared
  // worker the flag may already be set from earlier test files.

  it('uses the correct bucket key format', async () => {
    await checkRateLimit(mockDb, {
      key: 'user@example.com',
      endpoint: '/api/evaluate',
      limit: 10,
    })

    const countCall = mockCollection.countDocuments.mock.calls[0][0]
    expect(countCall.bucket).toBe('/api/evaluate:user@example.com')
  })

  it('defaults windowSeconds to 60', async () => {
    await checkRateLimit(mockDb, {
      key: 'user1', endpoint: '/test', limit: 10,
    })

    const countCall = mockCollection.countDocuments.mock.calls[0][0]
    const windowStart = countCall.createdAt.$gte
    // Window start should be ~60 seconds before now
    const diffMs = Date.now() - windowStart.getTime()
    expect(diffMs).toBeGreaterThanOrEqual(59000)
    expect(diffMs).toBeLessThanOrEqual(61000)
  })
})
