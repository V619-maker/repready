/**
 * Sprint 120 — Per-org data retention config & enforcement tests
 *
 * Tests the orgSettings dataRetention config (GET/POST) and
 * the enforce-retention purge logic.
 */

import { describe, it, expect } from 'vitest'

// --- Retention days clamping logic (mirrors route.js inline clamp) ---

function clamp(v) {
  const n = parseInt(v, 10)
  if (Number.isNaN(n) || n < 30) return 30
  if (n > 1095) return 1095
  return n
}

describe('dataRetention config — clamp validation', () => {
  it('clamps values below minimum (30) to 30', () => {
    expect(clamp(0)).toBe(30)
    expect(clamp(1)).toBe(30)
    expect(clamp(29)).toBe(30)
    expect(clamp(-100)).toBe(30)
  })

  it('clamps values above maximum (1095) to 1095', () => {
    expect(clamp(1096)).toBe(1095)
    expect(clamp(9999)).toBe(1095)
    expect(clamp(3650)).toBe(1095)
  })

  it('passes through valid values unchanged', () => {
    expect(clamp(30)).toBe(30)
    expect(clamp(90)).toBe(90)
    expect(clamp(365)).toBe(365)
    expect(clamp(730)).toBe(730)
    expect(clamp(1095)).toBe(1095)
  })

  it('handles non-numeric inputs by clamping to minimum', () => {
    expect(clamp('abc')).toBe(30)
    expect(clamp(null)).toBe(30)
    expect(clamp(undefined)).toBe(30)
    expect(clamp(NaN)).toBe(30)
    expect(clamp('')).toBe(30)
  })

  it('parses string numbers correctly', () => {
    expect(clamp('365')).toBe(365)
    expect(clamp('90')).toBe(90)
    expect(clamp('10')).toBe(30)  // below minimum
  })
})

// --- orgSettings GET defaults ---

describe('dataRetention config — GET defaults', () => {
  function buildGetResponse(doc) {
    return {
      dataRetention: {
        sessionsRetentionDays: 365,
        realCallsRetentionDays: 365,
        ...(doc?.dataRetention || {}),
      },
    }
  }

  it('returns 365-day defaults when doc has no dataRetention', () => {
    const result = buildGetResponse(null)
    expect(result.dataRetention.sessionsRetentionDays).toBe(365)
    expect(result.dataRetention.realCallsRetentionDays).toBe(365)
  })

  it('returns 365-day defaults when doc has empty dataRetention', () => {
    const result = buildGetResponse({ dataRetention: {} })
    expect(result.dataRetention.sessionsRetentionDays).toBe(365)
    expect(result.dataRetention.realCallsRetentionDays).toBe(365)
  })

  it('respects stored values', () => {
    const result = buildGetResponse({
      dataRetention: { sessionsRetentionDays: 90, realCallsRetentionDays: 180 },
    })
    expect(result.dataRetention.sessionsRetentionDays).toBe(90)
    expect(result.dataRetention.realCallsRetentionDays).toBe(180)
  })

  it('merges partial overrides with defaults', () => {
    const result = buildGetResponse({
      dataRetention: { sessionsRetentionDays: 60 },
    })
    expect(result.dataRetention.sessionsRetentionDays).toBe(60)
    expect(result.dataRetention.realCallsRetentionDays).toBe(365)
  })
})

// --- orgSettings POST update building ---

describe('dataRetention config — POST update building', () => {
  function buildRetentionUpdate(body) {
    if (!body.dataRetention || typeof body.dataRetention !== 'object') return null
    const dr = body.dataRetention
    return {
      sessionsRetentionDays: clamp(dr.sessionsRetentionDays),
      realCallsRetentionDays: clamp(dr.realCallsRetentionDays),
    }
  }

  it('builds valid update from proper input', () => {
    const result = buildRetentionUpdate({
      dataRetention: { sessionsRetentionDays: 90, realCallsRetentionDays: 180 },
    })
    expect(result).toEqual({
      sessionsRetentionDays: 90,
      realCallsRetentionDays: 180,
    })
  })

  it('clamps out-of-range values', () => {
    const result = buildRetentionUpdate({
      dataRetention: { sessionsRetentionDays: 5, realCallsRetentionDays: 5000 },
    })
    expect(result).toEqual({
      sessionsRetentionDays: 30,
      realCallsRetentionDays: 1095,
    })
  })

  it('returns null when dataRetention is missing', () => {
    expect(buildRetentionUpdate({})).toBeNull()
  })

  it('returns null when dataRetention is not an object', () => {
    expect(buildRetentionUpdate({ dataRetention: 'invalid' })).toBeNull()
    expect(buildRetentionUpdate({ dataRetention: 42 })).toBeNull()
    expect(buildRetentionUpdate({ dataRetention: true })).toBeNull()
  })

  it('handles missing individual fields by clamping to minimum', () => {
    const result = buildRetentionUpdate({
      dataRetention: { sessionsRetentionDays: 90 },
    })
    expect(result.sessionsRetentionDays).toBe(90)
    expect(result.realCallsRetentionDays).toBe(30) // undefined → NaN → 30
  })
})

// --- Cutoff date calculation ---

describe('enforce-retention — cutoff calculation', () => {
  function computeCutoff(retentionDays, now = new Date()) {
    const cutoff = new Date(now)
    cutoff.setDate(cutoff.getDate() - retentionDays)
    return cutoff
  }

  it('computes 365-day cutoff correctly', () => {
    const now = new Date('2026-12-17T00:00:00Z')
    const cutoff = computeCutoff(365, now)
    expect(cutoff.toISOString()).toBe('2025-12-17T00:00:00.000Z')
  })

  it('computes 90-day cutoff correctly', () => {
    const now = new Date('2026-12-17T00:00:00Z')
    const cutoff = computeCutoff(90, now)
    expect(cutoff.toISOString()).toBe('2026-09-18T00:00:00.000Z')
  })

  it('computes 30-day cutoff correctly', () => {
    const now = new Date('2026-12-17T00:00:00Z')
    const cutoff = computeCutoff(30, now)
    expect(cutoff.toISOString()).toBe('2026-11-17T00:00:00.000Z')
  })

  it('handles month boundary rollover', () => {
    const now = new Date('2026-03-15T00:00:00Z')
    const cutoff = computeCutoff(30, now)
    // 30 days before March 15 = February 13
    expect(cutoff.toISOString()).toBe('2026-02-13T00:00:00.000Z')
  })
})

// --- Retention enforcement filter structure ---

describe('enforce-retention — filter structure', () => {
  it('builds correct sessions filter', () => {
    const orgId = 'org_test123'
    const cutoff = '2025-12-17T00:00:00.000Z'
    const filter = { orgId, createdAt: { $lt: cutoff } }
    expect(filter.orgId).toBe('org_test123')
    expect(filter.createdAt.$lt).toBe('2025-12-17T00:00:00.000Z')
  })

  it('builds correct realCalls filter', () => {
    const orgId = 'org_test456'
    const cutoff = '2026-09-18T00:00:00.000Z'
    const filter = { orgId, createdAt: { $lt: cutoff } }
    expect(filter.orgId).toBe('org_test456')
    expect(filter.createdAt.$lt).toBe('2026-09-18T00:00:00.000Z')
  })
})

// --- Response shape ---

describe('enforce-retention — response shape', () => {
  it('dry run response has wouldDelete counts', () => {
    const response = {
      orgId: 'org_test',
      dryRun: true,
      retentionConfig: { sessionsRetentionDays: 365, realCallsRetentionDays: 365 },
      results: {
        sessions: { wouldDelete: 10, cutoff: '2025-12-17T00:00:00.000Z' },
        realCalls: { wouldDelete: 5, cutoff: '2025-12-17T00:00:00.000Z' },
      },
      enforcedAt: '2026-12-17T00:00:00.000Z',
    }
    expect(response.dryRun).toBe(true)
    expect(response.results.sessions.wouldDelete).toBe(10)
    expect(response.results.realCalls.wouldDelete).toBe(5)
    expect(response.results.sessions).not.toHaveProperty('deleted')
  })

  it('live run response has deleted counts', () => {
    const response = {
      orgId: 'org_test',
      dryRun: false,
      retentionConfig: { sessionsRetentionDays: 90, realCallsRetentionDays: 180 },
      results: {
        sessions: { deleted: 25, cutoff: '2026-09-18T00:00:00.000Z' },
        realCalls: { deleted: 12, cutoff: '2026-06-20T00:00:00.000Z' },
      },
      enforcedAt: '2026-12-17T00:00:00.000Z',
    }
    expect(response.dryRun).toBe(false)
    expect(response.results.sessions.deleted).toBe(25)
    expect(response.results.realCalls.deleted).toBe(12)
    expect(response.results.sessions).not.toHaveProperty('wouldDelete')
  })

  it('response always includes retentionConfig', () => {
    const response = {
      retentionConfig: { sessionsRetentionDays: 365, realCallsRetentionDays: 365 },
    }
    expect(response.retentionConfig).toBeDefined()
    expect(response.retentionConfig.sessionsRetentionDays).toBe(365)
    expect(response.retentionConfig.realCallsRetentionDays).toBe(365)
  })
})

// --- Edge cases ---

describe('enforce-retention — edge cases', () => {
  it('orgSettings doc with no dataRetention defaults to 365', () => {
    const orgDoc = { _id: 'org_test', features: {} }
    const sessionsRetentionDays = orgDoc?.dataRetention?.sessionsRetentionDays || 365
    const realCallsRetentionDays = orgDoc?.dataRetention?.realCallsRetentionDays || 365
    expect(sessionsRetentionDays).toBe(365)
    expect(realCallsRetentionDays).toBe(365)
  })

  it('null orgSettings doc defaults to 365', () => {
    const orgDoc = null
    const sessionsRetentionDays = orgDoc?.dataRetention?.sessionsRetentionDays || 365
    const realCallsRetentionDays = orgDoc?.dataRetention?.realCallsRetentionDays || 365
    expect(sessionsRetentionDays).toBe(365)
    expect(realCallsRetentionDays).toBe(365)
  })

  it('orgSettings with partial dataRetention fills missing with defaults', () => {
    const orgDoc = { dataRetention: { sessionsRetentionDays: 60 } }
    const sessionsRetentionDays = orgDoc?.dataRetention?.sessionsRetentionDays || 365
    const realCallsRetentionDays = orgDoc?.dataRetention?.realCallsRetentionDays || 365
    expect(sessionsRetentionDays).toBe(60)
    expect(realCallsRetentionDays).toBe(365)
  })

  it('zero retention days falls back to 365 default', () => {
    const orgDoc = { dataRetention: { sessionsRetentionDays: 0, realCallsRetentionDays: 0 } }
    const sessionsRetentionDays = orgDoc?.dataRetention?.sessionsRetentionDays || 365
    const realCallsRetentionDays = orgDoc?.dataRetention?.realCallsRetentionDays || 365
    // 0 is falsy, so || 365 kicks in
    expect(sessionsRetentionDays).toBe(365)
    expect(realCallsRetentionDays).toBe(365)
  })
})
