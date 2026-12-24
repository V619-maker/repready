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
const { dbRead, dbWrite, dbQuery, dbMutate, resolveTenantId } = await import('./db.mjs')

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

    const result = await dbQuery('sessions', { orgId: 'org1', _id: '123' }, { one: true })

    expect(mockDb.collection).toHaveBeenCalledWith('sessions')
    expect(findOneMock).toHaveBeenCalledWith(
      expect.objectContaining({ _id: '123' }),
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

  it('sanitizes filter to strip $ operators from non-scope keys', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    // Use valid orgId, test sanitization on a non-scope key
    await dbQuery('sessions', { orgId: 'org1', name: { $gt: '' } }, { one: true })

    // The $gt operator should have been stripped by sanitize()
    const calledFilter = findOneMock.mock.calls[0][0]
    expect(calledFilter.name).toBeDefined()
    expect(calledFilter.name.$gt).toBeUndefined()
  })

  it('uses custom timeout when provided', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', { orgId: 'org1' }, {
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

    await dbQuery('sessions', { orgId: 'org1' }, {
      one: true,
      projection: { userEmail: 1, createdAt: 1 },
    })

    expect(findOneMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ projection: { userEmail: 1, createdAt: 1 } })
    )
  })

  // ── Tenant scope enforcement tests ───────────────────────────────────

  it('throws when querying sessions without orgId or alternative key', async () => {
    await expect(
      dbQuery('sessions', { createdAt: { $gt: new Date() } }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows sessions query with orgId', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', { orgId: 'org1' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('rejects sessions query by userEmail alone (removed from ID_ONLY_BYPASS in Sprint 106)', async () => {
    // userEmail was removed from ID_ONLY_BYPASS.sessions — queries must use orgId or id
    await expect(
      dbQuery('sessions', { userEmail: 'a@b.com' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows sessions query with id (direct lookup bypass)', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('sessions', { id: 'session123' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('rejects crmDealId as alternative key for sessions', async () => {
    // crmDealId can collide across orgs — not safe as tenant boundary
    await expect(
      dbQuery('sessions', { crmDealId: 'deal-456' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('throws when querying productDocs without workspaceId', async () => {
    await expect(
      dbQuery('productDocs', { name: 'test' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows productDocs query with workspaceId', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('productDocs', { workspaceId: 'ws1' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('throws when querying workspaceSettings without _id', async () => {
    await expect(
      dbQuery('workspaceSettings', { 'crm.provider': 'hubspot' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows workspaceSettings query with _id', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('workspaceSettings', { _id: 'ws1' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  // ── Sprint 105: new TENANT_SCOPE entries ─────────────────────────────

  it('enforces scope on scoreResults (now in TENANT_SCOPE)', async () => {
    await expect(
      dbQuery('scoreResults', { sessionId: 's1' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows scoreResults query by id (ID_ONLY_BYPASS)', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('scoreResults', { id: 'sr-123' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('enforces scope on webhookEvents', async () => {
    await expect(
      dbQuery('webhookEvents', { event: 'session.scored' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows webhookEvents query by workspaceId', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('webhookEvents', { workspaceId: 'ws1' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('allows webhookEvents query by id (ID_ONLY_BYPASS)', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('webhookEvents', { id: 'evt-123' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('enforces scope on orgSettings', async () => {
    await expect(
      dbQuery('orgSettings', { orgName: 'Acme' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows orgSettings query by _id', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('orgSettings', { _id: 'org_123' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('allows orgCriteria query by _id (scope key changed from orgId)', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('orgCriteria', { _id: 'org_123' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('allows ssoConfig query by _id (scope key changed from orgId)', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    await dbQuery('ssoConfig', { _id: 'org_123' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('allows unscoped collection without scope key', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    // users is not in TENANT_SCOPE — no enforcement
    await dbQuery('users', { email: 'a@b.com' }, { one: true })
    expect(findOneMock).toHaveBeenCalled()
  })

  it('allows skipScopeCheck to bypass enforcement', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    // Would normally throw — no orgId
    await dbQuery('sessions', { createdAt: { $gt: new Date() } }, {
      one: true,
      skipScopeCheck: true,
    })
    expect(findOneMock).toHaveBeenCalled()
  })

  // ── Value validation tests ─────────────────────────────────────────

  it('rejects null scope key value', async () => {
    await expect(
      dbQuery('sessions', { orgId: null }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('rejects empty string scope key value', async () => {
    await expect(
      dbQuery('sessions', { orgId: '' }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('rejects Mongo operator object as scope key value', async () => {
    await expect(
      dbQuery('sessions', { orgId: { $ne: null } }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('rejects $in array as scope key value', async () => {
    await expect(
      dbQuery('sessions', { orgId: { $in: ['org1', 'org2'] } }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('rejects zero as scope key value', async () => {
    await expect(
      dbQuery('sessions', { orgId: 0 }, { one: true })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('handles null/undefined filter on unscoped collection', async () => {
    const findOneMock = vi.fn().mockResolvedValue(null)
    mockDb.collection.mockReturnValue({ findOne: findOneMock })

    // Use an unscoped collection (e.g. _migrations) so null filter is valid
    await dbQuery('_migrations', null, { one: true })

    // sanitize(null) returns null, the || {} fallback should give empty object
    expect(findOneMock).toHaveBeenCalledWith(
      {},
      expect.any(Object)
    )
  })
})

// ── dbMutate tests ──────────────────────────────────────────────────────

describe('dbMutate()', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls insertOne on the correct collection', async () => {
    const insertOneMock = vi.fn().mockResolvedValue({ insertedId: 'abc' })
    mockDb.collection.mockReturnValue({ insertOne: insertOneMock })

    const result = await dbMutate('sessions', 'insertOne', {
      orgId: 'org1', userEmail: 'a@b.com', persona: 'test',
    })

    expect(mockDb.collection).toHaveBeenCalledWith('sessions')
    expect(insertOneMock).toHaveBeenCalled()
    expect(result).toEqual({ insertedId: 'abc' })
  })

  it('calls updateOne with sanitized filter', async () => {
    const updateOneMock = vi.fn().mockResolvedValue({ modifiedCount: 1 })
    mockDb.collection.mockReturnValue({ updateOne: updateOneMock })

    await dbMutate('sessions', 'updateOne',
      { orgId: 'org1', _id: 'sess1' },
      { $set: { status: 'done' } }
    )

    expect(updateOneMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 'org1', _id: 'sess1' }),
      { $set: { status: 'done' } },
      {}
    )
  })

  it('calls deleteMany with filter', async () => {
    const deleteManyMock = vi.fn().mockResolvedValue({ deletedCount: 3 })
    mockDb.collection.mockReturnValue({ deleteMany: deleteManyMock })

    await dbMutate('sessions', 'deleteMany', { orgId: 'org1', userEmail: 'a@b.com' })

    expect(deleteManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 'org1', userEmail: 'a@b.com' })
    )
  })

  it('throws on tenant scope violation for insertOne without scope key', async () => {
    // persona alone doesn't satisfy orgId scope or any ID_ONLY_BYPASS key
    await expect(
      dbMutate('sessions', 'insertOne', { persona: 'test', createdAt: new Date().toISOString() })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('throws on tenant scope violation for updateOne without scope key', async () => {
    await expect(
      dbMutate('sessions', 'updateOne', { _id: 'sess1' }, { $set: { status: 'done' } })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('throws on tenant scope violation for deleteMany without scope key', async () => {
    // createdAt alone doesn't satisfy orgId scope or any ID_ONLY_BYPASS key
    await expect(
      dbMutate('sessions', 'deleteMany', { createdAt: { $lt: new Date().toISOString() } })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('rejects sessions deleteMany by userEmail without skipScopeCheck (Sprint 106)', async () => {
    // userEmail removed from ID_ONLY_BYPASS.sessions — must use skipScopeCheck
    await expect(
      dbMutate('sessions', 'deleteMany', { userEmail: 'a@b.com' })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows sessions deleteMany by userEmail with skipScopeCheck', async () => {
    const deleteResult = { deletedCount: 3 }
    const deleteManyMock = vi.fn().mockResolvedValue(deleteResult)
    mockDb.collection.mockReturnValue({ deleteMany: deleteManyMock })

    const result = await dbMutate('sessions', 'deleteMany',
      { userEmail: 'a@b.com' }, null, { skipScopeCheck: true })
    expect(deleteManyMock).toHaveBeenCalledWith({ userEmail: 'a@b.com' })
    expect(result.deletedCount).toBe(3)
  })

  it('rejects insertOne with only ID_ONLY_BYPASS key (no scope key) — Sprint 106', async () => {
    // Inserts must carry the primary tenant key so encryption knows which DEK to use.
    // ID_ONLY_BYPASS is not allowed for inserts.
    await expect(
      dbMutate('realCalls', 'insertOne', { id: 'rc-123', transcript: '...' })
    ).rejects.toThrow('Tenant scope violation')
  })

  it('allows insertOne with valid scope key', async () => {
    const insertOneMock = vi.fn().mockResolvedValue({ insertedId: 'x' })
    mockDb.collection.mockReturnValue({ insertOne: insertOneMock })

    await dbMutate('realCalls', 'insertOne', { userEmail: 'a@b.com', transcript: '...' })
    expect(insertOneMock).toHaveBeenCalled()
  })

  it('allows insertOne with both scope key and ID_ONLY_BYPASS key', async () => {
    const insertOneMock = vi.fn().mockResolvedValue({ insertedId: 'z' })
    mockDb.collection.mockReturnValue({ insertOne: insertOneMock })

    // Having the scope key is what matters — id is bonus
    await dbMutate('sessions', 'insertOne', { orgId: 'org1', id: 'sess-1', persona: 'test' })
    expect(insertOneMock).toHaveBeenCalled()
  })

  it('allows skipScopeCheck on writes', async () => {
    const insertOneMock = vi.fn().mockResolvedValue({ insertedId: 'y' })
    mockDb.collection.mockReturnValue({ insertOne: insertOneMock })

    await dbMutate('auditLogs', 'insertOne',
      { action: 'login', timestamp: new Date() },
      null,
      { skipScopeCheck: true }
    )
    expect(insertOneMock).toHaveBeenCalled()
  })

  it('rejects unsupported operation', async () => {
    await expect(
      dbMutate('sessions', 'replaceOne', { orgId: 'org1' }, { data: 'new' })
    ).rejects.toThrow('unsupported operation')
  })

  it('rejects Mongo operator in scope key for writes', async () => {
    await expect(
      dbMutate('sessions', 'updateOne',
        { orgId: { $ne: null } },
        { $set: { status: 'done' } }
      )
    ).rejects.toThrow('Tenant scope violation')
  })
})

// ── resolveTenantId tests ───────────────────────────────────────────────

describe('resolveTenantId()', () => {
  it('returns workspaceId for workspace-scoped collections', () => {
    expect(resolveTenantId('productDocs', { workspaceId: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('scenarios', { workspaceId: 'personal:user_abc' })).toBe('personal:user_abc')
    expect(resolveTenantId('webhookEvents', { workspaceId: 'acme.com' })).toBe('acme.com')
  })

  it('returns _id for singleton collections (workspaceSettings uses workspaceId as _id)', () => {
    expect(resolveTenantId('workspaceSettings', { _id: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('workspaceSettings', { _id: 'personal:user_abc' })).toBe('personal:user_abc')
  })

  it('returns orgId for org-scoped collections', () => {
    expect(resolveTenantId('sessions', { orgId: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('assignments', { orgId: 'gmail.com' })).toBe('gmail.com')
    expect(resolveTenantId('scoreResults', { orgId: 'acme.com' })).toBe('acme.com')
  })

  it('returns _id for org-scoped singleton collections (orgCriteria, orgSettings, ssoConfig)', () => {
    expect(resolveTenantId('orgCriteria', { _id: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('orgSettings', { _id: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('ssoConfig', { _id: 'acme.com' })).toBe('acme.com')
  })

  it('returns userEmail for user-scoped collections', () => {
    expect(resolveTenantId('realCalls', { userEmail: 'user@acme.com' })).toBe('user@acme.com')
  })

  it('returns null for unknown collections', () => {
    expect(resolveTenantId('unknownCollection', { orgId: 'acme.com' })).toBeNull()
  })

  it('returns null when the required field is missing', () => {
    expect(resolveTenantId('sessions', {})).toBeNull()
    // sessions uses PREFER_WORKSPACE_ID — workspaceId is a valid tenant key
    expect(resolveTenantId('sessions', { workspaceId: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('productDocs', { orgId: 'acme.com' })).toBeNull()
  })

  it('returns null for empty string values', () => {
    expect(resolveTenantId('sessions', { orgId: '' })).toBeNull()
  })

  it('returns null for non-string values', () => {
    expect(resolveTenantId('sessions', { orgId: 123 })).toBeNull()
    expect(resolveTenantId('sessions', { orgId: null })).toBeNull()
    expect(resolveTenantId('sessions', { orgId: undefined })).toBeNull()
  })

  it('handles null/undefined filterOrDoc gracefully', () => {
    expect(resolveTenantId('sessions', null)).toBeNull()
    expect(resolveTenantId('sessions', undefined)).toBeNull()
  })

  it('differentiates free-email workspace vs org tenant ids', () => {
    // Company email: orgId === workspaceId
    expect(resolveTenantId('sessions', { orgId: 'acme.com' })).toBe('acme.com')
    expect(resolveTenantId('productDocs', { workspaceId: 'acme.com' })).toBe('acme.com')

    // Free email: orgId !== workspaceId — each resolves to its own scope
    expect(resolveTenantId('sessions', { orgId: 'gmail.com' })).toBe('gmail.com')
    expect(resolveTenantId('productDocs', { workspaceId: 'personal:user_xyz' })).toBe('personal:user_xyz')
  })
})

describe('Sprint 122 P0 dbQuery / dbMutate fixes', () => {
  it('supports count: true on dbQuery and calls countDocuments', async () => {
    const countDocuments = vi.fn().mockResolvedValue(42)
    mockDb.collection.mockReturnValue({ countDocuments })

    const total = await dbQuery('sessions', { orgId: 'acme.com' }, { count: true })
    expect(total).toBe(42)
    expect(countDocuments).toHaveBeenCalledWith(
      { orgId: 'acme.com' },
      expect.objectContaining({ maxTimeMS: 5000 })
    )
  })

  it('decrypts encrypted fields when projection is exclusion-only ({ _id: 0 })', async () => {
    const prevEnabled = process.env.ENCRYPTION_ENABLED
    const prevKey = process.env.ENCRYPTION_MASTER_KEY
    process.env.ENCRYPTION_ENABLED = 'true'
    process.env.ENCRYPTION_MASTER_KEY = 'a'.repeat(64)

    const { _resetKeyProvider, _clearDekCache, getTenantDek, encryptDoc } = await import('./crypto.mjs')
    _resetKeyProvider()
    _clearDekCache()

    try {
      const tenantKeysStore = new Map()
      const tenantKeysCol = {
        findOne: vi.fn(async (filter) => tenantKeysStore.get(filter._id) || null),
        insertOne: vi.fn(async (doc) => {
          tenantKeysStore.set(doc._id, doc)
          return { insertedId: doc._id }
        }),
      }
      const { dek, kv } = await getTenantDek('acme.com', async () => ({
        collection: () => tenantKeysCol,
      }))
      const encryptedDoc = encryptDoc(
        { id: 's1', orgId: 'acme.com', transcript: 'Secret sales call' },
        'sessions',
        'acme.com',
        dek,
        kv
      )
      const findOne = vi.fn().mockResolvedValue(encryptedDoc)
      mockDb.collection.mockImplementation((name) =>
        name === 'tenantKeys' ? tenantKeysCol : { findOne }
      )

      const result = await dbQuery(
        'sessions',
        { orgId: 'acme.com' },
        { one: true, projection: { _id: 0 } }
      )
      expect(result.transcript).toBe('Secret sales call')
    } finally {
      if (prevEnabled === undefined) delete process.env.ENCRYPTION_ENABLED
      else process.env.ENCRYPTION_ENABLED = prevEnabled
      if (prevKey === undefined) delete process.env.ENCRYPTION_MASTER_KEY
      else process.env.ENCRYPTION_MASTER_KEY = prevKey
      _resetKeyProvider()
      _clearDekCache()
    }
  })

  it('forwards { session } to col.insertOne when ENCRYPTION_ENABLED=true', async () => {
    const prevEnabled = process.env.ENCRYPTION_ENABLED
    const prevKey = process.env.ENCRYPTION_MASTER_KEY
    process.env.ENCRYPTION_ENABLED = 'true'
    process.env.ENCRYPTION_MASTER_KEY = 'a'.repeat(64)

    const { _resetKeyProvider, _clearDekCache, isEncryptedEnvelope } = await import('./crypto.mjs')
    _resetKeyProvider()
    _clearDekCache()

    try {
      const tenantKeysStore = new Map()
      const tenantKeysCol = {
        findOne: vi.fn(async (filter) => tenantKeysStore.get(filter._id) || null),
        insertOne: vi.fn(async (doc) => {
          tenantKeysStore.set(doc._id, doc)
          return { insertedId: doc._id }
        }),
      }
      const sessionsInsertOne = vi.fn().mockResolvedValue({ acknowledged: true, insertedId: 's2' })
      mockDb.collection.mockImplementation((name) =>
        name === 'tenantKeys' ? tenantKeysCol : { insertOne: sessionsInsertOne }
      )

      const fakeSession = { id: 'mongo-txn-session' }
      await dbMutate(
        'sessions',
        'insertOne',
        { orgId: 'acme.com', transcript: 'Encrypted inside txn' },
        null,
        { session: fakeSession }
      )

      expect(sessionsInsertOne).toHaveBeenCalledTimes(1)
      const [insertedDoc, mongoOpts] = sessionsInsertOne.mock.calls[0]
      expect(isEncryptedEnvelope(insertedDoc.transcript)).toBe(true)
      expect(mongoOpts).toEqual({ session: fakeSession })
    } finally {
      if (prevEnabled === undefined) delete process.env.ENCRYPTION_ENABLED
      else process.env.ENCRYPTION_ENABLED = prevEnabled
      if (prevKey === undefined) delete process.env.ENCRYPTION_MASTER_KEY
      else process.env.ENCRYPTION_MASTER_KEY = prevKey
      _resetKeyProvider()
      _clearDekCache()
    }
  })
})
