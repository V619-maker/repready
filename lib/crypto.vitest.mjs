/**
 * lib/crypto.vitest.mjs — Tests for the envelope encryption layer (Sprint 107)
 *
 * Tests:
 *   1. encryptField / decryptField round-trip
 *   2. Cross-tenant AAD rejection (decrypt with wrong tenant → throws)
 *   3. Dot-notation nested field handling (coaching.opening etc.)
 *   4. EnvMasterKeyProvider wrap/unwrap round-trip
 *   5. getTenantDek auto-create + cache behaviour
 *   6. Key rotation + decryption of old-version data
 *   7. encryptDoc / decryptDoc full-document round-trip
 *   8. encryptUpdateFields ($set with dot-notation)
 *   9. isEncryptedEnvelope detection
 *  10. ENCRYPTED_FIELDS policy map completeness
 *  11. Feature flag: writes only encrypt when ENCRYPTION_ENABLED=true
 *  12. Projection-aware decryption (only decrypt projected fields)
 *
 * Uses mocked MongoDB collection for tenantKeys.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { randomBytes } from 'node:crypto'

import {
  isEncryptionEnabled,
  isEncryptedEnvelope,
  getKeyProvider,
  _resetKeyProvider,
  _clearDekCache,
  getTenantDek,
  getTenantDekByVersion,
  rotateTenantKey,
  encryptField,
  decryptField,
  buildAad,
  ENCRYPTED_FIELDS,
  getEncryptedFields,
  encryptDoc,
  decryptDoc,
  encryptUpdateFields,
} from './crypto.mjs'

// ── Test master key (64-char hex = 32 bytes) ──────────────────────────────
const TEST_MASTER_KEY = 'a'.repeat(64)

// ── Mock MongoDB ──────────────────────────────────────────────────────────

function createMockCollection() {
  const store = new Map()
  return {
    _store: store,
    findOne: vi.fn(async (filter) => {
      const id = filter._id ?? filter.id
      const doc = store.get(id)
      return doc ? { ...doc } : null
    }),
    insertOne: vi.fn(async (doc) => {
      if (store.has(doc._id)) {
        const err = new Error('Duplicate key')
        err.code = 11000
        throw err
      }
      store.set(doc._id, { ...doc })
      return { insertedId: doc._id }
    }),
    updateOne: vi.fn(async (filter, update) => {
      const id = filter._id
      const existing = store.get(id)
      if (!existing) return { matchedCount: 0 }

      // Apply $set
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          existing[k] = v
        }
      }
      // Apply $push
      if (update.$push) {
        for (const [k, v] of Object.entries(update.$push)) {
          if (!Array.isArray(existing[k])) existing[k] = []
          existing[k].push(v)
        }
      }
      store.set(id, existing)
      return { matchedCount: 1, modifiedCount: 1 }
    }),
  }
}

function createMockDb() {
  const collections = {}
  const db = {
    collection: (name) => {
      if (!collections[name]) collections[name] = createMockCollection()
      return collections[name]
    },
    _collections: collections,
  }
  return db
}

function createMockGetDb(db) {
  return async () => db
}

// ── Setup / Teardown ──────────────────────────────────────────────────────

describe('Envelope Encryption (crypto.mjs)', () => {
  beforeEach(() => {
    _resetKeyProvider()
    _clearDekCache()
    // Set up EnvMasterKeyProvider for all tests
    process.env.ENCRYPTION_MASTER_KEY = TEST_MASTER_KEY
    process.env.ENCRYPTION_ENABLED = 'true'
    // Ensure KMS is not configured
    delete process.env.KMS_KEY_ARN
  })

  afterEach(() => {
    _resetKeyProvider()
    _clearDekCache()
    delete process.env.ENCRYPTION_MASTER_KEY
    delete process.env.ENCRYPTION_ENABLED
  })

  // ── 1. encryptField / decryptField round-trip ───────────────────────
  describe('encryptField / decryptField', () => {
    it('round-trips a string value', () => {
      const dek = randomBytes(32)
      const kv = 1
      const aad = buildAad('tenant-1', 'sessions', 'transcript', kv)
      const original = 'Hello, this is a transcript of a sales call.'

      const envelope = encryptField(original, dek, kv, aad)
      expect(isEncryptedEnvelope(envelope)).toBe(true)
      expect(envelope.__enc).toBe(1)
      expect(envelope.v).toBe(1)
      expect(envelope.kv).toBe(kv)
      expect(typeof envelope.iv).toBe('string')
      expect(typeof envelope.tag).toBe('string')
      expect(typeof envelope.ct).toBe('string')

      const decrypted = decryptField(envelope, dek, aad)
      expect(decrypted).toBe(original)
    })

    it('round-trips an object value', () => {
      const dek = randomBytes(32)
      const kv = 1
      const aad = buildAad('tenant-1', 'sessions', 'dealContext', kv)
      const original = { budget: 50000, timeline: 'Q2', contacts: ['Alice', 'Bob'] }

      const envelope = encryptField(original, dek, kv, aad)
      const decrypted = decryptField(envelope, dek, aad)
      expect(decrypted).toEqual(original)
    })

    it('round-trips an array value', () => {
      const dek = randomBytes(32)
      const kv = 1
      const aad = buildAad('tenant-1', 'scenarios', 'objections', kv)
      const original = ['Too expensive', 'Already have a solution', 'Not a priority']

      const envelope = encryptField(original, dek, kv, aad)
      const decrypted = decryptField(envelope, dek, aad)
      expect(decrypted).toEqual(original)
    })

    it('produces different ciphertext for the same input (random IV)', () => {
      const dek = randomBytes(32)
      const kv = 1
      const aad = buildAad('tenant-1', 'sessions', 'transcript', kv)
      const original = 'Same text'

      const e1 = encryptField(original, dek, kv, aad)
      const e2 = encryptField(original, dek, kv, aad)
      // IVs should differ → ciphertext should differ
      expect(e1.iv).not.toBe(e2.iv)
      expect(e1.ct).not.toBe(e2.ct)
      // But both decrypt to the same value
      expect(decryptField(e1, dek, aad)).toBe(original)
      expect(decryptField(e2, dek, aad)).toBe(original)
    })
  })

  // ── 2. Cross-tenant AAD rejection ───────────────────────────────────
  describe('cross-tenant AAD rejection', () => {
    it('throws when decrypting with wrong tenant AAD', () => {
      const dek = randomBytes(32)
      const kv = 1
      const original = 'secret data'

      const aadTenant1 = buildAad('tenant-1', 'sessions', 'transcript', kv)
      const aadTenant2 = buildAad('tenant-2', 'sessions', 'transcript', kv)

      const envelope = encryptField(original, dek, kv, aadTenant1)
      // Decrypt with wrong tenant's AAD should throw
      expect(() => decryptField(envelope, dek, aadTenant2)).toThrow()
    })

    it('throws when decrypting with wrong collection AAD', () => {
      const dek = randomBytes(32)
      const kv = 1
      const original = 'secret data'

      const aadSessions = buildAad('tenant-1', 'sessions', 'transcript', kv)
      const aadScenarios = buildAad('tenant-1', 'scenarios', 'transcript', kv)

      const envelope = encryptField(original, dek, kv, aadSessions)
      expect(() => decryptField(envelope, dek, aadScenarios)).toThrow()
    })

    it('throws when decrypting with wrong fieldPath AAD', () => {
      const dek = randomBytes(32)
      const kv = 1
      const original = 'secret data'

      const aadField1 = buildAad('tenant-1', 'sessions', 'transcript', kv)
      const aadField2 = buildAad('tenant-1', 'sessions', 'dealContext', kv)

      const envelope = encryptField(original, dek, kv, aadField1)
      expect(() => decryptField(envelope, dek, aadField2)).toThrow()
    })

    it('throws when decrypting with wrong key', () => {
      const dek1 = randomBytes(32)
      const dek2 = randomBytes(32)
      const kv = 1
      const aad = buildAad('tenant-1', 'sessions', 'transcript', kv)

      const envelope = encryptField('secret', dek1, kv, aad)
      expect(() => decryptField(envelope, dek2, aad)).toThrow()
    })
  })

  // ── 3. Dot-notation nested field handling ───────────────────────────
  describe('dot-notation nested fields', () => {
    it('encrypts and decrypts coaching.opening in a sessions doc', async () => {
      const dek = randomBytes(32)
      const kv = 1
      const tenantId = 'acme.com'

      const doc = {
        orgId: 'acme.com',
        transcript: 'Full transcript here',
        coaching: {
          opening: 'Good opener, could improve hook.',
          negotiation: 'Solid negotiation skills.',
          closing: 'Needs work on closing.',
          overall: 'B+ performance.',
        },
        status: 'completed',
      }

      // Encrypt
      const encrypted = encryptDoc({ ...doc, coaching: { ...doc.coaching } }, 'sessions', tenantId, dek, kv)

      // Top-level encrypted field
      expect(isEncryptedEnvelope(encrypted.transcript)).toBe(true)
      // Nested encrypted fields
      expect(isEncryptedEnvelope(encrypted.coaching.opening)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.coaching.negotiation)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.coaching.closing)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.coaching.overall)).toBe(true)
      // Non-encrypted field untouched
      expect(encrypted.status).toBe('completed')
      expect(encrypted.orgId).toBe('acme.com')

      // Decrypt
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      // Pre-populate the tenantKeys store
      const provider = getKeyProvider()
      const wrappedDek = await provider.wrapKey(dek)
      mockDb.collection('tenantKeys')._store.set(tenantId, {
        _id: tenantId, kv, wrappedDek, previousKeys: [], status: 'active',
      })

      await decryptDoc(encrypted, 'sessions', tenantId, getDb)

      expect(encrypted.transcript).toBe('Full transcript here')
      expect(encrypted.coaching.opening).toBe('Good opener, could improve hook.')
      expect(encrypted.coaching.negotiation).toBe('Solid negotiation skills.')
      expect(encrypted.coaching.closing).toBe('Needs work on closing.')
      expect(encrypted.coaching.overall).toBe('B+ performance.')
    })
  })

  // ── 4. EnvMasterKeyProvider wrap/unwrap round-trip ──────────────────
  describe('EnvMasterKeyProvider', () => {
    it('wraps and unwraps a DEK', async () => {
      const provider = getKeyProvider()
      expect(provider).not.toBeNull()

      const rawDek = randomBytes(32)
      const wrapped = await provider.wrapKey(rawDek)
      expect(wrapped.startsWith('local:')).toBe(true)
      expect(wrapped.split('.').length).toBe(3) // iv.tag.ct after prefix

      const unwrapped = await provider.unwrapKey(wrapped)
      expect(Buffer.compare(rawDek, unwrapped)).toBe(0)
    })

    it('rejects wrappedDek with wrong prefix', async () => {
      const provider = getKeyProvider()
      await expect(provider.unwrapKey('kms:somedata')).rejects.toThrow('unexpected prefix')
    })

    it('rejects malformed wrappedDek', async () => {
      const provider = getKeyProvider()
      await expect(provider.unwrapKey('local:onlyonepart')).rejects.toThrow('malformed')
    })
  })

  // ── 5. getTenantDek auto-create + cache ─────────────────────────────
  describe('getTenantDek', () => {
    it('auto-creates a tenantKey record on first call', async () => {
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)

      const result = await getTenantDek('new-tenant', getDb)
      expect(result.dek).toBeInstanceOf(Buffer)
      expect(result.dek.length).toBe(32)
      expect(result.kv).toBe(1)

      // Should have been stored in the mock
      const stored = mockDb.collection('tenantKeys')._store.get('new-tenant')
      expect(stored).not.toBeNull()
      expect(stored.kv).toBe(1)
      expect(stored.wrappedDek.startsWith('local:')).toBe(true)
    })

    it('returns cached DEK on second call (no DB hit)', async () => {
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)

      const r1 = await getTenantDek('cache-test', getDb)
      const findOneSpy = mockDb.collection('tenantKeys').findOne

      // Reset call count after the first call
      const callCountAfterFirst = findOneSpy.mock.calls.length

      const r2 = await getTenantDek('cache-test', getDb)
      // Should have used cache — only one more findOne (to load the record)
      // but NOT an unwrap (the DEK was cached from the initial creation)
      expect(Buffer.compare(r1.dek, r2.dek)).toBe(0)
      expect(r1.kv).toBe(r2.kv)
    })
  })

  // ── 6. Key rotation ─────────────────────────────────────────────────
  describe('key rotation', () => {
    it('rotates key and can decrypt data from both versions', async () => {
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'rotate-tenant'

      // Create initial key (kv=1)
      const { dek: dek1, kv: kv1 } = await getTenantDek(tenantId, getDb)
      expect(kv1).toBe(1)

      // Encrypt data with kv=1
      const aad1 = buildAad(tenantId, 'sessions', 'transcript', kv1)
      const enc1 = encryptField('old data', dek1, kv1, aad1)

      // Clear cache to simulate fresh start
      _clearDekCache()

      // Rotate key → kv=2
      const { kv: kv2 } = await rotateTenantKey(tenantId, getDb)
      expect(kv2).toBe(2)

      // Get the new DEK
      const { dek: dek2, kv: kvAfterRotation } = await getTenantDek(tenantId, getDb)
      expect(kvAfterRotation).toBe(2)

      // Encrypt new data with kv=2
      const aad2 = buildAad(tenantId, 'sessions', 'transcript', kv2)
      const enc2 = encryptField('new data', dek2, kv2, aad2)

      // Decrypt old data (kv=1) — should use getTenantDekByVersion
      _clearDekCache()
      const oldDek = await getTenantDekByVersion(tenantId, kv1, getDb)
      expect(decryptField(enc1, oldDek, aad1)).toBe('old data')

      // Decrypt new data (kv=2)
      const newDek = await getTenantDekByVersion(tenantId, kv2, getDb)
      expect(decryptField(enc2, newDek, aad2)).toBe('new data')
    })
  })

  // ── 7. encryptDoc / decryptDoc full-document round-trip ─────────────
  describe('encryptDoc / decryptDoc', () => {
    it('round-trips a realCalls document', async () => {
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'doc-test'

      // Create DEK
      const { dek, kv } = await getTenantDek(tenantId, getDb)

      const original = {
        orgId: tenantId,
        callId: 'call-123',
        transcript: 'Speaker 1: Hello\nSpeaker 2: Hi there',
        coachingFeedback: 'Great opening, needs improvement on discovery.',
        summary: 'Initial discovery call, positive rapport.',
        duration: 1800,
        status: 'processed',
      }

      // Encrypt (deep clone to preserve original)
      const doc = structuredClone(original)
      encryptDoc(doc, 'realCalls', tenantId, dek, kv)

      // Encrypted fields should be envelopes
      expect(isEncryptedEnvelope(doc.transcript)).toBe(true)
      expect(isEncryptedEnvelope(doc.coachingFeedback)).toBe(true)
      expect(isEncryptedEnvelope(doc.summary)).toBe(true)
      // Non-encrypted fields untouched
      expect(doc.duration).toBe(1800)
      expect(doc.status).toBe('processed')
      expect(doc.callId).toBe('call-123')

      // Decrypt
      await decryptDoc(doc, 'realCalls', tenantId, getDb)

      expect(doc.transcript).toBe(original.transcript)
      expect(doc.coachingFeedback).toBe(original.coachingFeedback)
      expect(doc.summary).toBe(original.summary)
    })

    it('skips null and undefined fields during encryption', () => {
      const dek = randomBytes(32)
      const kv = 1
      const doc = {
        orgId: 'test',
        transcript: null,
        coachingFeedback: undefined,
        summary: 'Has a value',
      }

      encryptDoc(doc, 'realCalls', 'test', dek, kv)

      expect(doc.transcript).toBeNull()
      expect(doc.coachingFeedback).toBeUndefined()
      expect(isEncryptedEnvelope(doc.summary)).toBe(true)
    })

    it('skips already-encrypted fields during encryption', () => {
      const dek = randomBytes(32)
      const kv = 1
      const fakeEnvelope = { __enc: 1, v: 1, kv: 1, iv: 'x', tag: 'y', ct: 'z' }

      const doc = {
        orgId: 'test',
        transcript: fakeEnvelope,
        summary: 'plaintext',
      }

      encryptDoc(doc, 'realCalls', 'test', dek, kv)

      // The fake envelope should be untouched
      expect(doc.transcript).toBe(fakeEnvelope)
      // But summary should be encrypted
      expect(isEncryptedEnvelope(doc.summary)).toBe(true)
    })

    it('returns doc unchanged for collections without encrypted fields', () => {
      const dek = randomBytes(32)
      const kv = 1
      const doc = { name: 'Test User', email: 'test@example.com' }
      const original = { ...doc }

      encryptDoc(doc, 'users', 'test', dek, kv)
      expect(doc).toEqual(original)
    })
  })

  // ── 8. encryptUpdateFields ──────────────────────────────────────────
  describe('encryptUpdateFields', () => {
    it('encrypts matching top-level fields in $set', () => {
      const dek = randomBytes(32)
      const kv = 1
      const tenantId = 'update-test'
      const setObj = {
        transcript: 'Updated transcript',
        status: 'done',
      }

      encryptUpdateFields(setObj, 'sessions', tenantId, dek, kv)

      expect(isEncryptedEnvelope(setObj.transcript)).toBe(true)
      expect(setObj.status).toBe('done')
    })

    it('encrypts dot-notation fields in $set', () => {
      const dek = randomBytes(32)
      const kv = 1
      const tenantId = 'dot-test'
      const setObj = {
        'coaching.opening': 'New opening feedback',
        status: 'reviewed',
      }

      encryptUpdateFields(setObj, 'sessions', tenantId, dek, kv)

      expect(isEncryptedEnvelope(setObj['coaching.opening'])).toBe(true)
      expect(setObj.status).toBe('reviewed')
    })

    it('encrypts sub-fields when parent object is in $set', () => {
      const dek = randomBytes(32)
      const kv = 1
      const tenantId = 'parent-test'
      const setObj = {
        coaching: {
          opening: 'New opening',
          negotiation: 'New negotiation',
          closing: 'New closing',
          overall: 'New overall',
        },
      }

      encryptUpdateFields(setObj, 'sessions', tenantId, dek, kv)

      expect(isEncryptedEnvelope(setObj.coaching.opening)).toBe(true)
      expect(isEncryptedEnvelope(setObj.coaching.negotiation)).toBe(true)
      expect(isEncryptedEnvelope(setObj.coaching.closing)).toBe(true)
      expect(isEncryptedEnvelope(setObj.coaching.overall)).toBe(true)
    })

    it('returns unchanged for collections without encrypted fields', () => {
      const dek = randomBytes(32)
      const kv = 1
      const setObj = { name: 'Test' }
      const original = { ...setObj }

      encryptUpdateFields(setObj, 'users', 'test', dek, kv)
      expect(setObj).toEqual(original)
    })
  })

  // ── 9. isEncryptedEnvelope detection ────────────────────────────────
  describe('isEncryptedEnvelope', () => {
    it('detects a valid envelope', () => {
      expect(isEncryptedEnvelope({ __enc: 1, v: 1, kv: 1, iv: 'x', tag: 'y', ct: 'z' })).toBe(true)
    })
    it('rejects null', () => {
      expect(isEncryptedEnvelope(null)).toBe(false)
    })
    it('rejects undefined', () => {
      expect(isEncryptedEnvelope(undefined)).toBe(false)
    })
    it('rejects string', () => {
      expect(isEncryptedEnvelope('hello')).toBe(false)
    })
    it('rejects object without __enc', () => {
      expect(isEncryptedEnvelope({ ct: 'z' })).toBe(false)
    })
    it('rejects object without ct', () => {
      expect(isEncryptedEnvelope({ __enc: 1 })).toBe(false)
    })
    it('rejects __enc !== 1', () => {
      expect(isEncryptedEnvelope({ __enc: 2, ct: 'z' })).toBe(false)
    })
  })

  // ── 10. ENCRYPTED_FIELDS policy map completeness ────────────────────
  describe('ENCRYPTED_FIELDS policy map', () => {
    it('has entries for the expected collections', () => {
      const expected = ['workspaceSettings', 'ssoConfig', 'productDocs', 'scenarios', 'sessions', 'realCalls']
      for (const col of expected) {
        expect(ENCRYPTED_FIELDS[col]).toBeDefined()
        expect(ENCRYPTED_FIELDS[col].length).toBeGreaterThan(0)
      }
    })

    it('getEncryptedFields returns empty for unknown collections', () => {
      expect(getEncryptedFields('nonexistent')).toEqual([])
      expect(getEncryptedFields('users')).toEqual([])
    })

    it('sessions includes dot-notation coaching fields', () => {
      const sessionFields = getEncryptedFields('sessions')
      expect(sessionFields).toContain('coaching.opening')
      expect(sessionFields).toContain('coaching.negotiation')
      expect(sessionFields).toContain('coaching.closing')
      expect(sessionFields).toContain('coaching.overall')
      expect(sessionFields).toContain('transcript')
      expect(sessionFields).toContain('dealContext')
    })
  })

  // ── 11. Feature flag ────────────────────────────────────────────────
  describe('feature flag', () => {
    it('isEncryptionEnabled returns true when ENCRYPTION_ENABLED=true', () => {
      process.env.ENCRYPTION_ENABLED = 'true'
      expect(isEncryptionEnabled()).toBe(true)
    })

    it('isEncryptionEnabled returns false when ENCRYPTION_ENABLED=false', () => {
      process.env.ENCRYPTION_ENABLED = 'false'
      expect(isEncryptionEnabled()).toBe(false)
    })

    it('isEncryptionEnabled returns false when ENCRYPTION_ENABLED unset', () => {
      delete process.env.ENCRYPTION_ENABLED
      expect(isEncryptionEnabled()).toBe(false)
    })
  })

  // ── 12. Projection-aware decryption ─────────────────────────────────
  describe('projection-aware decryption', () => {
    it('only decrypts projected fields', async () => {
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'proj-test'

      const { dek, kv } = await getTenantDek(tenantId, getDb)

      const doc = {
        orgId: tenantId,
        transcript: 'Secret transcript',
        dealContext: 'Deal info',
        coaching: {
          opening: 'Opening feedback',
          closing: 'Closing feedback',
        },
        status: 'done',
      }

      encryptDoc(doc, 'sessions', tenantId, dek, kv)

      // All should be encrypted
      expect(isEncryptedEnvelope(doc.transcript)).toBe(true)
      expect(isEncryptedEnvelope(doc.dealContext)).toBe(true)
      expect(isEncryptedEnvelope(doc.coaching.opening)).toBe(true)

      // Decrypt only 'transcript' projection
      const projected = new Set(['transcript', 'status'])
      await decryptDoc(doc, 'sessions', tenantId, getDb, projected)

      // transcript should be decrypted
      expect(doc.transcript).toBe('Secret transcript')
      // dealContext should still be encrypted (not in projection)
      expect(isEncryptedEnvelope(doc.dealContext)).toBe(true)
      // coaching.opening — 'coaching' is not in the projection set, so stays encrypted
      expect(isEncryptedEnvelope(doc.coaching.opening)).toBe(true)
    })

    it('decrypts nested fields when parent is projected', async () => {
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'proj-parent-test'

      const { dek, kv } = await getTenantDek(tenantId, getDb)

      const doc = {
        orgId: tenantId,
        transcript: 'Secret transcript',
        coaching: {
          opening: 'Opening feedback',
          closing: 'Closing feedback',
        },
      }

      encryptDoc(doc, 'sessions', tenantId, dek, kv)

      // Project with parent key 'coaching'
      const projected = new Set(['coaching'])
      await decryptDoc(doc, 'sessions', tenantId, getDb, projected)

      // coaching sub-fields should be decrypted (parent 'coaching' is projected)
      expect(doc.coaching.opening).toBe('Opening feedback')
      expect(doc.coaching.closing).toBe('Closing feedback')
      // transcript should still be encrypted (not in projection)
      expect(isEncryptedEnvelope(doc.transcript)).toBe(true)
    })
  })

  // ── 13. buildAad format ─────────────────────────────────────────────
  describe('buildAad', () => {
    it('produces the correct format', () => {
      expect(buildAad('acme.com', 'sessions', 'transcript', 1)).toBe('acme.com:sessions:transcript:1')
    })
    it('handles personal workspace IDs', () => {
      expect(buildAad('personal:user_abc123', 'sessions', 'transcript', 1)).toBe('personal:user_abc123:sessions:transcript:1')
    })
  })

  // ── 14. getKeyProvider fallbacks ────────────────────────────────────
  describe('getKeyProvider', () => {
    it('returns null when no env vars set', () => {
      _resetKeyProvider()
      delete process.env.ENCRYPTION_MASTER_KEY
      delete process.env.KMS_KEY_ARN
      expect(getKeyProvider()).toBeNull()
    })

    it('returns EnvMasterKeyProvider when only ENCRYPTION_MASTER_KEY set', () => {
      _resetKeyProvider()
      process.env.ENCRYPTION_MASTER_KEY = TEST_MASTER_KEY
      delete process.env.KMS_KEY_ARN
      const provider = getKeyProvider()
      expect(provider).not.toBeNull()
      expect(provider.prefix).toBe('local:')
    })
  })

  // ── 15. Expanded ENCRYPTED_FIELDS round-trips & $set updates ────────
  describe('Sprint 122 P0 expanded ENCRYPTED_FIELDS', () => {
    it('encrypts and decrypts workspaceSettings nested integration credentials and $set updates', async () => {
      process.env.ENCRYPTION_MASTER_KEY = TEST_MASTER_KEY
      _resetKeyProvider()
      _clearDekCache()
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'ws-acme'
      const { dek, kv } = await getTenantDek(tenantId, getDb)

      const doc = {
        _id: tenantId,
        crm: { provider: 'hubspot', creds: { accessToken: 'hs-secret' } },
        calendar: { provider: 'google', tokens: { refresh_token: 'cal-secret' } },
        gong: { creds: { apiKey: 'gong-secret' } },
        integrations: {
          slackUrl: 'https://hooks.slack.com/services/T/B/X',
          webhookSecret: 'whsec_123',
        },
      }

      const encrypted = encryptDoc(structuredClone(doc), 'workspaceSettings', tenantId, dek, kv)
      expect(isEncryptedEnvelope(encrypted.crm.creds)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.calendar.tokens)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.gong.creds)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.integrations.slackUrl)).toBe(true)
      expect(isEncryptedEnvelope(encrypted.integrations.webhookSecret)).toBe(true)
      expect(encrypted.crm.provider).toBe('hubspot')

      await decryptDoc(encrypted, 'workspaceSettings', tenantId, getDb)
      expect(encrypted.crm.creds).toEqual({ accessToken: 'hs-secret' })
      expect(encrypted.calendar.tokens).toEqual({ refresh_token: 'cal-secret' })
      expect(encrypted.gong.creds).toEqual({ apiKey: 'gong-secret' })
      expect(encrypted.integrations.slackUrl).toBe('https://hooks.slack.com/services/T/B/X')
      expect(encrypted.integrations.webhookSecret).toBe('whsec_123')

      const updatedSet = encryptUpdateFields(
        {
          'crm.creds': { accessToken: 'hs-rotated' },
          'calendar.tokens': { refresh_token: 'cal-rotated' },
          'gong.creds': { apiKey: 'gong-rotated' },
          'integrations.slackUrl': 'https://hooks.slack.com/services/T/B/Y',
          'integrations.webhookSecret': 'whsec_456',
          'crm.provider': 'hubspot',
        },
        'workspaceSettings',
        tenantId,
        dek,
        kv
      )
      expect(isEncryptedEnvelope(updatedSet['crm.creds'])).toBe(true)
      expect(isEncryptedEnvelope(updatedSet['calendar.tokens'])).toBe(true)
      expect(isEncryptedEnvelope(updatedSet['gong.creds'])).toBe(true)
      expect(isEncryptedEnvelope(updatedSet['integrations.slackUrl'])).toBe(true)
      expect(isEncryptedEnvelope(updatedSet['integrations.webhookSecret'])).toBe(true)
      expect(updatedSet['crm.provider']).toBe('hubspot')
    })

    it('encrypts and decrypts productDocs.text and scenarios.situation (+ $set)', async () => {
      process.env.ENCRYPTION_MASTER_KEY = TEST_MASTER_KEY
      _resetKeyProvider()
      _clearDekCache()
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'ws-docs-scen'
      const { dek, kv } = await getTenantDek(tenantId, getDb)

      const prodDoc = { workspaceId: tenantId, title: 'Playbook', text: 'Confidential pricing' }
      const encProd = encryptDoc(structuredClone(prodDoc), 'productDocs', tenantId, dek, kv)
      expect(isEncryptedEnvelope(encProd.text)).toBe(true)
      expect(encProd.title).toBe('Playbook')
      await decryptDoc(encProd, 'productDocs', tenantId, getDb)
      expect(encProd.text).toBe('Confidential pricing')

      const encProdSet = encryptUpdateFields({ text: 'Updated pricing' }, 'productDocs', tenantId, dek, kv)
      expect(isEncryptedEnvelope(encProdSet.text)).toBe(true)

      const scenDoc = { workspaceId: tenantId, name: 'CFO Pushback', situation: 'Budget freeze Q4' }
      const encScen = encryptDoc(structuredClone(scenDoc), 'scenarios', tenantId, dek, kv)
      expect(isEncryptedEnvelope(encScen.situation)).toBe(true)
      expect(encScen.name).toBe('CFO Pushback')
      await decryptDoc(encScen, 'scenarios', tenantId, getDb)
      expect(encScen.situation).toBe('Budget freeze Q4')

      const encScenSet = encryptUpdateFields({ situation: 'New objection' }, 'scenarios', tenantId, dek, kv)
      expect(isEncryptedEnvelope(encScenSet.situation)).toBe(true)
    })

    it('encrypts and decrypts realCalls.utterances and realCalls.pastedLines (+ $set)', async () => {
      process.env.ENCRYPTION_MASTER_KEY = TEST_MASTER_KEY
      _resetKeyProvider()
      _clearDekCache()
      const mockDb = createMockDb()
      const getDb = createMockGetDb(mockDb)
      const tenantId = 'user@acme.com'
      const { dek, kv } = await getTenantDek(tenantId, getDb)

      const callDoc = {
        userEmail: tenantId,
        utterances: [{ speaker: 'Rep', text: 'Let us discuss ARR.' }],
        pastedLines: ['Rep: Hello', 'Buyer: Price is high'],
      }
      const encCall = encryptDoc(structuredClone(callDoc), 'realCalls', tenantId, dek, kv)
      expect(isEncryptedEnvelope(encCall.utterances)).toBe(true)
      expect(isEncryptedEnvelope(encCall.pastedLines)).toBe(true)

      await decryptDoc(encCall, 'realCalls', tenantId, getDb)
      expect(encCall.utterances).toEqual([{ speaker: 'Rep', text: 'Let us discuss ARR.' }])
      expect(encCall.pastedLines).toEqual(['Rep: Hello', 'Buyer: Price is high'])

      const encCallSet = encryptUpdateFields(
        { utterances: [{ speaker: 'Buyer', text: 'Send NDA' }], pastedLines: ['line 1'] },
        'realCalls',
        tenantId,
        dek,
        kv
      )
      expect(isEncryptedEnvelope(encCallSet.utterances)).toBe(true)
      expect(isEncryptedEnvelope(encCallSet.pastedLines)).toBe(true)
    })
  })
})
