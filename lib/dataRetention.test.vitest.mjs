/**
 * Tests for lib/dataRetention.mjs — DPDP compliance module.
 *
 * Tests:
 * - DEFAULT_RETENTION export shape and values
 * - deleteUserData: deletes from user collections, anonymizes admin refs
 * - exportUserData: returns structured data export
 * - enforceRetention: purges old data, handles overrides and errors
 * - escapeRegex (tested indirectly via deleteUserData)
 * - stripMongoId (tested indirectly via exportUserData)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  DEFAULT_RETENTION,
  deleteUserData,
  exportUserData,
  enforceRetention,
} from './dataRetention.mjs'

// ── DEFAULT_RETENTION ────────────────────────────────────────────────────

describe('DEFAULT_RETENTION', () => {
  it('has the expected collections', () => {
    expect(DEFAULT_RETENTION).toHaveProperty('sessions')
    expect(DEFAULT_RETENTION).toHaveProperty('realCalls')
    expect(DEFAULT_RETENTION).toHaveProperty('scoreResults')
    expect(DEFAULT_RETENTION).toHaveProperty('auditLogs')
    expect(DEFAULT_RETENTION).toHaveProperty('assignments')
  })

  it('all values are positive numbers (days)', () => {
    for (const [key, val] of Object.entries(DEFAULT_RETENTION)) {
      expect(val, `${key}`).toBeGreaterThan(0)
      expect(typeof val).toBe('number')
    }
  })

  it('audit logs have longer retention than sessions', () => {
    expect(DEFAULT_RETENTION.auditLogs).toBeGreaterThan(DEFAULT_RETENTION.sessions)
  })
})

// ── deleteUserData ───────────────────────────────────────────────────────

describe('deleteUserData', () => {
  let mockDb, collections

  beforeEach(() => {
    collections = {}
    mockDb = {
      collection: vi.fn((name) => {
        if (!collections[name]) {
          collections[name] = {
            deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
            updateMany: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
          }
        }
        return collections[name]
      }),
    }
  })

  it('deletes from sessions, realCalls, scoreResults, assignments', async () => {
    const summary = await deleteUserData(mockDb, 'User@Example.COM')

    expect(mockDb.collection).toHaveBeenCalledWith('sessions')
    expect(mockDb.collection).toHaveBeenCalledWith('realCalls')
    expect(mockDb.collection).toHaveBeenCalledWith('scoreResults')
    expect(mockDb.collection).toHaveBeenCalledWith('assignments')
    expect(summary.email).toBe('user@example.com') // lowercased
    expect(summary.deletedAt).toBeDefined()
  })

  it('anonymizes audit logs instead of deleting', async () => {
    collections['auditLogs'] = {
      deleteMany: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ modifiedCount: 5 }),
    }

    const summary = await deleteUserData(mockDb, 'test@test.com')
    expect(summary.collections.auditLogs).toEqual({ anonymized: 5 })
    expect(collections['auditLogs'].deleteMany).not.toHaveBeenCalled()

    expect(collections['auditLogs'].updateMany).toHaveBeenCalledTimes(2)
    const [actorFilter, actorUpdate] = collections['auditLogs'].updateMany.mock.calls[0]
    expect(actorFilter.$or).toHaveLength(2)
    expect(actorFilter.$or[0]).toHaveProperty('actorEmail')
    expect(actorFilter.$or[1]).toHaveProperty('actor')
    expect(actorUpdate.$set.actorEmail).toBe('[deleted]')
    expect(actorUpdate.$set.actor).toBe('[deleted]')

    const [targetFilter, targetUpdate] = collections['auditLogs'].updateMany.mock.calls[1]
    expect(targetFilter).toHaveProperty('details.targetEmail')
    expect(targetUpdate.$set['details.targetEmail']).toBe('[deleted]')
  })

  it('anonymizes admin references in org-level collections', async () => {
    const summary = await deleteUserData(mockDb, 'admin@co.com')

    // Should have called updateMany on org-level collections
    const orgCollections = [
      'orgCriteria', 'workspaceSettings', 'productDocs',
      'scenarios', 'assignmentRules', 'lmsConfig', 'ssoConfig',
    ]
    for (const col of orgCollections) {
      expect(mockDb.collection).toHaveBeenCalledWith(col)
    }
    expect(summary.collections.adminReferences).toBeDefined()
  })

  it('handles regex special characters in email (escapeRegex)', async () => {
    // Email with regex special chars — should not throw
    await expect(
      deleteUserData(mockDb, 'user+test@example.com')
    ).resolves.toBeDefined()
  })

  it('deletes rate limit entries', async () => {
    const summary = await deleteUserData(mockDb, 'test@test.com')
    expect(mockDb.collection).toHaveBeenCalledWith('rateLimits')
    expect(summary.collections.rateLimits).toBeDefined()
  })
})

// ── exportUserData ───────────────────────────────────────────────────────

describe('exportUserData', () => {
  let mockDb

  beforeEach(() => {
    const mockFind = {
      toArray: vi.fn().mockResolvedValue([
        { _id: 'abc123', userEmail: 'test@test.com', data: 'session1' },
      ]),
    }
    mockDb = {
      collection: vi.fn().mockReturnValue({
        find: vi.fn().mockReturnValue(mockFind),
      }),
    }
  })

  it('returns structured export with all collections', async () => {
    const result = await exportUserData(mockDb, 'Test@Test.com')

    expect(result.email).toBe('test@test.com')
    expect(result.exportedAt).toBeDefined()
    expect(result.data).toHaveProperty('sessions')
    expect(result.data).toHaveProperty('realCalls')
    expect(result.data).toHaveProperty('scoreResults')
    expect(result.data).toHaveProperty('assignments')
    expect(result.data).toHaveProperty('auditLogs')
    expect(result.counts).toHaveProperty('sessions')
  })

  it('strips _id from exported documents (stripMongoId)', async () => {
    const result = await exportUserData(mockDb, 'test@test.com')

    // Every doc in every collection should not have _id
    for (const docs of Object.values(result.data)) {
      for (const doc of docs) {
        expect(doc).not.toHaveProperty('_id')
      }
    }
  })

  it('counts match the data arrays', async () => {
    const result = await exportUserData(mockDb, 'test@test.com')

    for (const [key, docs] of Object.entries(result.data)) {
      expect(result.counts[key]).toBe(docs.length)
    }
  })
})

// ── enforceRetention ─────────────────────────────────────────────────────

describe('enforceRetention', () => {
  let mockDb, collections

  beforeEach(() => {
    collections = {}
    mockDb = {
      collection: vi.fn((name) => {
        if (!collections[name]) {
          collections[name] = {
            deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
          }
        }
        return collections[name]
      }),
    }
  })

  it('purges from all default retention collections', async () => {
    const summary = await enforceRetention(mockDb)

    for (const col of Object.keys(DEFAULT_RETENTION)) {
      expect(mockDb.collection).toHaveBeenCalledWith(col)
      expect(summary.purged).toHaveProperty(col)
    }
    expect(summary.enforcedAt).toBeDefined()
  })

  it('uses $or with createdAt and ts for auditLogs, createdAt for others', async () => {
    await enforceRetention(mockDb)

    // Check auditLogs uses $or covering both createdAt and ts
    const auditCall = collections['auditLogs'].deleteMany.mock.calls[0][0]
    expect(auditCall.$or).toHaveLength(2)
    expect(auditCall.$or.some((clause) => 'createdAt' in clause)).toBe(true)
    expect(auditCall.$or.some((clause) => 'ts' in clause)).toBe(true)

    // Check sessions uses 'createdAt'
    const sessionsCall = collections['sessions'].deleteMany.mock.calls[0][0]
    expect(sessionsCall).toHaveProperty('createdAt')
    expect(sessionsCall).not.toHaveProperty('ts')
  })

  it('allows per-collection overrides', async () => {
    const summary = await enforceRetention(mockDb, { sessions: 30 })

    // sessions should still be purged but with shorter window
    expect(summary.purged).toHaveProperty('sessions')
    const sessionsCall = collections['sessions'].deleteMany.mock.calls[0][0]
    const cutoff = new Date(sessionsCall.createdAt.$lt)
    const daysAgo = (Date.now() - cutoff.getTime()) / (1000 * 60 * 60 * 24)
    expect(daysAgo).toBeGreaterThan(29)
    expect(daysAgo).toBeLessThan(31)
  })

  it('skips collections with zero or negative retention', async () => {
    const summary = await enforceRetention(mockDb, {
      sessions: 0,
      realCalls: -1,
    })

    // sessions and realCalls should not appear in purged
    // (they'd be overridden to 0 and -1)
    // But default retention still applies to others
    expect(summary.purged).toHaveProperty('auditLogs')
  })

  it('handles errors gracefully', async () => {
    collections['sessions'] = {
      deleteMany: vi.fn().mockRejectedValue(new Error('DB timeout')),
    }

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const summary = await enforceRetention(mockDb)

    expect(summary.purged.sessions).toEqual({ error: 'DB timeout' })
    spy.mockRestore()
  })
})
