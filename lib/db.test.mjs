/**
 * Tests for lib/db.mjs — dbRead, dbQuery helpers.
 *
 * These test the error handling and control flow logic without
 * requiring a real MongoDB connection (uses mock functions).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Mock the MongoDB driver ──────────────────────────────────────────────
// We need to mock before importing db.mjs so it picks up the mock.
const mockDb = {
  collection: vi.fn(),
  command: vi.fn().mockResolvedValue({ ok: 1 }),
}
const mockClient = {
  connect: vi.fn().mockResolvedValue(undefined),
  db: vi.fn().mockReturnValue(mockDb),
  close: vi.fn(),
}

vi.mock('mongodb', () => {
  return {
    MongoClient: class MockMongoClient {
      constructor() {
        return mockClient
      }
    },
  }
})

// Mock migrations to avoid file system dependencies
vi.mock('./migrations.mjs', () => ({
  runMigrations: vi.fn().mockResolvedValue({ applied: [], skipped: [] }),
}))

// Set required env
vi.stubEnv('MONGO_URL', 'mongodb://localhost:27017')
vi.stubEnv('DB_NAME', 'repready_test')

// ── Import after mocking ─────────────────────────────────────────────────
const { dbRead, dbWrite, dbQuery } = await import('./db.mjs')

// ── dbRead tests ─────────────────────────────────────────────────────────

describe('dbRead()', () => {
  it('passes db to the read function and returns its result', async () => {
    const result = await dbRead(async (db) => {
      return { found: true }
    }, 'test.read')

    expect(result).toEqual({ found: true })
  })

  it('rethrows errors from the read function', async () => {
    await expect(
      dbRead(async () => {
        throw new Error('Read failed')
      }, 'test.failRead')
    ).rejects.toThrow('Read failed')
  })

  it('rethrows MongoDB network errors', async () => {
    const networkErr = new Error('connection reset')
    networkErr.name = 'MongoNetworkError'

    await expect(
      dbRead(async () => { throw networkErr }, 'test.networkFail')
    ).rejects.toThrow('connection reset')
  })

  it('rethrows MongoDB server selection errors', async () => {
    const selErr = new Error('no servers available')
    selErr.name = 'MongoServerSelectionError'

    await expect(
      dbRead(async () => { throw selErr }, 'test.selectionFail')
    ).rejects.toThrow('no servers available')
  })
})

// ── dbWrite tests ────────────────────────────────────────────────────────

describe('dbWrite()', () => {
  it('passes db to the write function and returns its result', async () => {
    const result = await dbWrite(async (db) => {
      return { insertedId: 'abc' }
    }, 'test.write')

    expect(result).toEqual({ insertedId: 'abc' })
  })

  it('rethrows errors from the write function', async () => {
    await expect(
      dbWrite(async () => {
        throw new Error('Write failed')
      }, 'test.failWrite')
    ).rejects.toThrow('Write failed')
  })
})

// ── dbQuery tests ────────────────────────────────────────────────────────

describe('dbQuery()', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls findOne when one=true', async () => {
    const findOneMock = vi.fn().mockResolvedValue({ _id: '123', name: 'test' })
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    const result = await dbQuery('sessions', { _id: '123' }, { one: true })

    expect(mockDb.collection).toHaveBeenCalledWith('sessions')
    expect(findOneMock).toHaveBeenCalledWith(
      { _id: '123' },
      expect.objectContaining({ maxTimeMS: 5000 })
    )
    expect(result).toEqual({ _id: '123', name: 'test' })
  })

  it('calls find().toArray() by default', async () => {
    const toArrayMock = vi.fn().mockResolvedValue([{ _id: '1' }, { _id: '2' }])
    const limitMock = vi.fn().mockReturnValue({ toArray: toArrayMock })
    const sortMock = vi.fn().mockReturnValue({ limit: limitMock })
    const findMock = vi.fn().mockReturnValue({ sort: sortMock, limit: limitMock, toArray: toArrayMock })
    mockDb.collection.mockReturnValue({ find: findMock })

    const result = await dbQuery('sessions', { orgId: 'org1' }, {
      sort: { createdAt: -1 },
      limit: 50,
    })

    expect(mockDb.collection).toHaveBeenCalledWith('sessions')
    expect(findMock).toHaveBeenCalledWith(
      { orgId: 'org1' },
      expect.objectContaining({ maxTimeMS: 5000 })
    )
    expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 })
    expect(limitMock).toHaveBeenCalledWith(50)
  })

  it('sanitizes filter to strip $ operators', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', { orgId: { $gt: '' } }, { one: true })

    // The $gt operator should have been stripped by sanitize()
    const calledFilter = findOneMock.mock.calls[0][0]
    expect(calledFilter.orgId).toBeDefined()
    expect(calledFilter.orgId.$gt).toBeUndefined()
  })

  it('uses custom timeout when provided', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', { _id: '123' }, {
      one: true,
      timeoutMs: 15000,
    })

    expect(findOneMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ maxTimeMS: 15000 })
    )
  })

  it('applies projection when provided', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', { _id: '123' }, {
      one: true,
      projection: { userEmail: 1, createdAt: 1 },
    })

    expect(findOneMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ projection: { userEmail: 1, createdAt: 1 } })
    )
  })

  it('handles null/undefined filter gracefully', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', null, { one: true })

    // sanitize(null) returns null, the || {} fallback should give empty object
    expect(findOneMock).toHaveBeenCalledWith(
      {},
      expect.any(Object)
    )
  })
})
