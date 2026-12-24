/**
 * lib/crypto.mjs — Envelope Encryption Layer (Sprint 107)
 *
 * AES-256-GCM envelope encryption for per-tenant field-level encryption.
 *
 * Architecture:
 *   1. Each tenant gets a unique Data Encryption Key (DEK) stored in `tenantKeys`.
 *   2. The DEK is wrapped (encrypted) by a Master Key via a KeyProvider.
 *   3. At runtime, the wrapped DEK is unwrapped (decrypted) and cached in memory.
 *   4. Individual fields are encrypted/decrypted with the unwrapped DEK.
 *
 * KeyProvider abstraction:
 *   - AwsKmsKeyProvider: uses AWS KMS in ap-south-1 (production)
 *   - EnvMasterKeyProvider: uses ENCRYPTION_MASTER_KEY env var (dev/test)
 *
 * Encrypted field format (envelope):
 *   { __enc: 1, v: 1, kv: <key-version>, iv: "base64", tag: "base64", ct: "base64" }
 *
 * AAD (Additional Authenticated Data) binds ciphertext to its context:
 *   `${tenantId}:${collection}:${fieldPath}:${kv}`
 */

import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'

// ── Constants ──────────────────────────────────────────────────────────────

const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12          // 96-bit IV for GCM
const TAG_BYTES = 16         // 128-bit auth tag
const DEK_BYTES = 32         // 256-bit DEK
const ENVELOPE_VERSION = 1

// DEK cache: bounded Map with TTL
const DEK_CACHE_MAX = 500
const DEK_CACHE_TTL_MS = 5 * 60 * 1000  // 5 minutes

// ── Feature flag ───────────────────────────────────────────────────────────

/**
 * Whether encryption is active for WRITES.
 * Reads always attempt decryption if the value looks like an envelope.
 */
export function isEncryptionEnabled() {
  return process.env.ENCRYPTION_ENABLED === 'true'
}

// ── Envelope detection ─────────────────────────────────────────────────────

/**
 * Check if a value is an encrypted envelope.
 * Used by decryption to decide whether to attempt decrypt.
 */
export function isEncryptedEnvelope(val) {
  return (
    val != null &&
    typeof val === 'object' &&
    val.__enc === 1 &&
    typeof val.ct === 'string'
  )
}

// ── KeyProvider interface ──────────────────────────────────────────────────

/**
 * Base class defining the KeyProvider interface.
 * Subclasses must implement wrapKey() and unwrapKey().
 */
class KeyProvider {
  /** @returns {string} Prefix for wrappedDek to identify which provider wrapped it */
  get prefix() { throw new Error('KeyProvider.prefix not implemented') }

  /**
   * Wrap (encrypt) a raw DEK.
   * @param {Buffer} rawDek - 32-byte plaintext DEK
   * @returns {Promise<string>} - Prefixed wrapped DEK string
   */
  async wrapKey(_rawDek) { throw new Error('KeyProvider.wrapKey not implemented') }

  /**
   * Unwrap (decrypt) a previously wrapped DEK.
   * @param {string} wrappedDek - Prefixed wrapped DEK string
   * @returns {Promise<Buffer>} - 32-byte plaintext DEK
   */
  async unwrapKey(_wrappedDek) { throw new Error('KeyProvider.unwrapKey not implemented') }
}

/**
 * AWS KMS KeyProvider — wraps/unwraps DEKs using AWS KMS.
 * Uses KMS_KEY_ARN env var and ap-south-1 region.
 * Wrapped DEKs are prefixed with "kms:" to identify the provider.
 */
class AwsKmsKeyProvider extends KeyProvider {
  constructor(keyArn) {
    super()
    this._keyArn = keyArn
    this._client = null
  }

  get prefix() { return 'kms:' }

  async _getClient() {
    if (!this._client) {
      // Dynamic import — only loaded when KMS is actually used
      const { KMSClient } = await import(/* webpackIgnore: true */ '@aws-sdk/client-kms')
      this._client = new KMSClient({ region: 'ap-south-1' })
    }
    return this._client
  }

  async wrapKey(rawDek) {
    const { EncryptCommand } = await import(/* webpackIgnore: true */ '@aws-sdk/client-kms')
    const client = await this._getClient()
    const result = await client.send(new EncryptCommand({
      KeyId: this._keyArn,
      Plaintext: rawDek,
    }))
    return this.prefix + Buffer.from(result.CiphertextBlob).toString('base64')
  }

  async unwrapKey(wrappedDek) {
    if (!wrappedDek.startsWith(this.prefix)) {
      throw new Error(`AwsKmsKeyProvider: unexpected prefix on wrappedDek`)
    }
    const { DecryptCommand } = await import(/* webpackIgnore: true */ '@aws-sdk/client-kms')
    const client = await this._getClient()
    const cipherBlob = Buffer.from(wrappedDek.slice(this.prefix.length), 'base64')
    const result = await client.send(new DecryptCommand({
      CiphertextBlob: cipherBlob,
    }))
    return Buffer.from(result.Plaintext)
  }
}

/**
 * Env-based KeyProvider — wraps/unwraps DEKs using a local master key
 * from ENCRYPTION_MASTER_KEY env var. Uses AES-256-GCM for the wrap itself.
 * Wrapped DEKs are prefixed with "local:" to identify the provider.
 *
 * This is the development/test fallback when AWS KMS isn't configured.
 */
class EnvMasterKeyProvider extends KeyProvider {
  constructor(masterKeyHex) {
    super()
    if (!masterKeyHex || masterKeyHex.length !== 64) {
      throw new Error('ENCRYPTION_MASTER_KEY must be a 64-char hex string (32 bytes)')
    }
    this._masterKey = Buffer.from(masterKeyHex, 'hex')
  }

  get prefix() { return 'local:' }

  async wrapKey(rawDek) {
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(ALGORITHM, this._masterKey, iv)
    const ct = Buffer.concat([cipher.update(rawDek), cipher.final()])
    const tag = cipher.getAuthTag()
    // Format: local:<iv-b64>.<tag-b64>.<ct-b64>
    return this.prefix + [
      iv.toString('base64'),
      tag.toString('base64'),
      ct.toString('base64'),
    ].join('.')
  }

  async unwrapKey(wrappedDek) {
    if (!wrappedDek.startsWith(this.prefix)) {
      throw new Error('EnvMasterKeyProvider: unexpected prefix on wrappedDek')
    }
    const parts = wrappedDek.slice(this.prefix.length).split('.')
    if (parts.length !== 3) throw new Error('EnvMasterKeyProvider: malformed wrappedDek')
    const [ivB64, tagB64, ctB64] = parts
    const iv = Buffer.from(ivB64, 'base64')
    const tag = Buffer.from(tagB64, 'base64')
    const ct = Buffer.from(ctB64, 'base64')
    const decipher = createDecipheriv(ALGORITHM, this._masterKey, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()])
  }
}

// ── KeyProvider factory ────────────────────────────────────────────────────

let _keyProvider = null

/**
 * Get or create the active KeyProvider.
 * - If KMS_KEY_ARN is set → AwsKmsKeyProvider
 * - Else if ENCRYPTION_MASTER_KEY is set → EnvMasterKeyProvider
 * - Else → null (encryption not configured)
 */
export function getKeyProvider() {
  if (_keyProvider) return _keyProvider
  const kmsArn = process.env.KMS_KEY_ARN
  const masterKey = process.env.ENCRYPTION_MASTER_KEY
  if (kmsArn) {
    _keyProvider = new AwsKmsKeyProvider(kmsArn)
  } else if (masterKey) {
    _keyProvider = new EnvMasterKeyProvider(masterKey)
  }
  return _keyProvider
}

/** For tests: reset the cached provider so env changes take effect. */
export function _resetKeyProvider() {
  _keyProvider = null
}

// ── DEK cache ──────────────────────────────────────────────────────────────

/** @type {Map<string, { dek: Buffer, expiresAt: number }>} */
const _dekCache = new Map()

/** @type {Map<string, Promise<Buffer>>} In-flight dedup: prevents parallel unwraps */
const _dekInflight = new Map()

function _dekCacheKey(tenantId, kv) {
  return `${tenantId}:${kv}`
}

function _getCachedDek(tenantId, kv) {
  const key = _dekCacheKey(tenantId, kv)
  const entry = _dekCache.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    _dekCache.delete(key)
    return null
  }
  return entry.dek
}

function _setCachedDek(tenantId, kv, dek) {
  // Evict oldest entries if cache is full
  if (_dekCache.size >= DEK_CACHE_MAX) {
    const firstKey = _dekCache.keys().next().value
    _dekCache.delete(firstKey)
  }
  _dekCache.set(_dekCacheKey(tenantId, kv), {
    dek,
    expiresAt: Date.now() + DEK_CACHE_TTL_MS,
  })
}

/** For tests: clear the DEK cache. */
export function _clearDekCache() {
  _dekCache.clear()
  _dekInflight.clear()
}

// ── tenantKeys collection management ───────────────────────────────────────

/**
 * Get or create the DEK for a tenant. Returns the unwrapped (plaintext) DEK.
 *
 * Flow:
 *   1. Check in-memory cache
 *   2. Load from tenantKeys collection
 *   3. If not found, generate new DEK, wrap it, store it
 *   4. Unwrap the stored DEK
 *   5. Cache and return
 *
 * @param {string} tenantId - The tenant identifier
 * @param {Function} getDb - Async function that returns the MongoDB Db instance
 * @returns {Promise<{ dek: Buffer, kv: number }>} - Plaintext DEK and key version
 */
export async function getTenantDek(tenantId, getDb) {
  const provider = getKeyProvider()
  if (!provider) throw new Error('No encryption key provider configured')

  // Load the tenant key record from DB
  const db = await getDb()
  const col = db.collection('tenantKeys')
  let record = await col.findOne({ _id: tenantId })

  if (!record) {
    // Generate a new DEK for this tenant
    const rawDek = randomBytes(DEK_BYTES)
    const wrappedDek = await provider.wrapKey(rawDek)
    const now = new Date().toISOString()
    const newRecord = {
      _id: tenantId,
      kv: 1,
      wrappedDek,
      previousKeys: [],
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    try {
      await col.insertOne(newRecord)
      record = newRecord
    } catch (err) {
      // Race condition: another process created it first
      if (err.code === 11000) {
        record = await col.findOne({ _id: tenantId })
        if (!record) throw new Error(`tenantKeys race: insert conflict but record missing for ${tenantId}`)
      } else {
        throw err
      }
    }
    // Cache and return the freshly generated DEK (no need to unwrap)
    _setCachedDek(tenantId, record.kv, rawDek)
    return { dek: rawDek, kv: record.kv }
  }

  // Record exists — check cache first
  const cached = _getCachedDek(tenantId, record.kv)
  if (cached) return { dek: cached, kv: record.kv }

  // Unwrap with in-flight dedup
  const inflightKey = _dekCacheKey(tenantId, record.kv)
  let inflightPromise = _dekInflight.get(inflightKey)
  if (!inflightPromise) {
    inflightPromise = provider.unwrapKey(record.wrappedDek)
    _dekInflight.set(inflightKey, inflightPromise)
  }
  try {
    const dek = await inflightPromise
    _setCachedDek(tenantId, record.kv, dek)
    return { dek, kv: record.kv }
  } finally {
    _dekInflight.delete(inflightKey)
  }
}

/**
 * Get a DEK by specific key version (for decryption of older data).
 * Checks current key first, then previousKeys array.
 */
export async function getTenantDekByVersion(tenantId, kv, getDb) {
  const provider = getKeyProvider()
  if (!provider) throw new Error('No encryption key provider configured')

  // Check cache
  const cached = _getCachedDek(tenantId, kv)
  if (cached) return cached

  const db = await getDb()
  const record = await db.collection('tenantKeys').findOne({ _id: tenantId })
  if (!record) throw new Error(`No tenantKey found for ${tenantId}`)

  let wrappedDek = null
  if (record.kv === kv) {
    wrappedDek = record.wrappedDek
  } else {
    const prev = (record.previousKeys || []).find(k => k.kv === kv)
    if (prev) wrappedDek = prev.wrappedDek
  }
  if (!wrappedDek) throw new Error(`Key version ${kv} not found for tenant ${tenantId}`)

  const dek = await provider.unwrapKey(wrappedDek)
  _setCachedDek(tenantId, kv, dek)
  return dek
}

/**
 * Rotate the DEK for a tenant.
 * - Generates a new DEK
 * - Pushes the old one to previousKeys with retiredAt timestamp
 * - Bumps kv
 *
 * Existing encrypted data stays readable via getTenantDekByVersion.
 * A backfill script re-encrypts data with the new DEK.
 */
export async function rotateTenantKey(tenantId, getDb) {
  const provider = getKeyProvider()
  if (!provider) throw new Error('No encryption key provider configured')

  const db = await getDb()
  const col = db.collection('tenantKeys')
  const record = await col.findOne({ _id: tenantId })
  if (!record) throw new Error(`No tenantKey found for ${tenantId}`)

  const newDek = randomBytes(DEK_BYTES)
  const newWrappedDek = await provider.wrapKey(newDek)
  const now = new Date().toISOString()

  await col.updateOne({ _id: tenantId }, {
    $set: {
      kv: record.kv + 1,
      wrappedDek: newWrappedDek,
      updatedAt: now,
    },
    $push: {
      previousKeys: {
        kv: record.kv,
        wrappedDek: record.wrappedDek,
        retiredAt: now,
      },
    },
  })

  // Invalidate old cache entry
  _dekCache.delete(_dekCacheKey(tenantId, record.kv))
  // Cache the new DEK
  _setCachedDek(tenantId, record.kv + 1, newDek)

  return { kv: record.kv + 1 }
}

// ── Field-level encryption/decryption ──────────────────────────────────────

/**
 * Encrypt a single field value.
 *
 * @param {*} plainValue - The value to encrypt (will be JSON-serialized)
 * @param {Buffer} dek - 32-byte plaintext DEK
 * @param {number} kv - Key version
 * @param {string} aad - Additional Authenticated Data string
 * @returns {{ __enc: 1, v: 1, kv: number, iv: string, tag: string, ct: string }}
 */
export function encryptField(plainValue, dek, kv, aad) {
  const plaintext = Buffer.from(JSON.stringify(plainValue), 'utf8')
  const iv = randomBytes(IV_BYTES)
  const aadBuf = Buffer.from(aad, 'utf8')

  const cipher = createCipheriv(ALGORITHM, dek, iv)
  cipher.setAAD(aadBuf)
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    __enc: 1,
    v: ENVELOPE_VERSION,
    kv,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  }
}

/**
 * Decrypt a single encrypted envelope.
 *
 * @param {{ __enc: 1, v: 1, kv: number, iv: string, tag: string, ct: string }} envelope
 * @param {Buffer} dek - 32-byte plaintext DEK for this envelope's kv
 * @param {string} aad - Additional Authenticated Data string (must match encryption)
 * @returns {*} - The decrypted, JSON-parsed original value
 */
export function decryptField(envelope, dek, aad) {
  const iv = Buffer.from(envelope.iv, 'base64')
  const tag = Buffer.from(envelope.tag, 'base64')
  const ct = Buffer.from(envelope.ct, 'base64')
  const aadBuf = Buffer.from(aad, 'utf8')

  const decipher = createDecipheriv(ALGORITHM, dek, iv)
  decipher.setAuthTag(tag)
  decipher.setAAD(aadBuf)
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()])
  return JSON.parse(plaintext.toString('utf8'))
}

/**
 * Build the AAD string for a field.
 * Format: `${tenantId}:${collection}:${fieldPath}:${kv}`
 */
export function buildAad(tenantId, collection, fieldPath, kv) {
  return `${tenantId}:${collection}:${fieldPath}:${kv}`
}

// ── ENCRYPTED_FIELDS policy map ────────────────────────────────────────────

/**
 * Declarative map of which fields to encrypt in each collection.
 * Only fields listed here are encrypted; everything else stays plaintext.
 */
export const ENCRYPTED_FIELDS = {
  workspaceSettings: [
    // Actual nested credential & webhook paths used by route.js
    'crm.creds',
    'calendar.tokens',
    'gong.creds',
    'integrations.slackUrl',
    'integrations.teamsUrl',
    'integrations.webhookUrl',
    'integrations.webhookSecret',
    // Legacy flat keys retained for backward compatibility
    'crmAccessToken', 'crmRefreshToken', 'crmClientSecret',
    'googleAccessToken', 'googleRefreshToken',
  ],
  ssoConfig: [
    'clientSecret',
    'certificate', 'privateKey',
  ],
  productDocs: [
    'text', 'content', 'extractedText', 'summary',
  ],
  scenarios: [
    'situation', 'systemPrompt', 'background', 'hiddenMotivation', 'objections', 'context',
  ],
  sessions: [
    'transcript', 'dealContext', 'verdict',
    'whatYouDidRight', 'whatYouDidWrong', 'oneThingToFixNext',
    'coaching.opening', 'coaching.negotiation', 'coaching.closing', 'coaching.overall',
  ],
  realCalls: [
    'transcript', 'utterances', 'pastedLines',
    'coachingFeedback', 'summary',
    'verdict', 'whatYouDidRight', 'whatYouDidWrong', 'oneThingToFixNext',
    'whatYouDidRightEvidence', 'whatYouDidWrongEvidence', 'oneThingToFixNextEvidence',
    'analysts',
  ],
}

/**
 * Get the list of encrypted fields for a collection.
 * Returns empty array if the collection has no encrypted fields.
 */
export function getEncryptedFields(collection) {
  return ENCRYPTED_FIELDS[collection] || []
}

// ── Document-level encrypt/decrypt helpers ─────────────────────────────────

/**
 * Get a nested value from a document using a dot-notation path.
 * e.g. getNestedValue(doc, 'coaching.opening') → doc.coaching.opening
 */
function getNestedValue(obj, path) {
  const parts = path.split('.')
  let current = obj
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined
    current = current[part]
  }
  return current
}

/**
 * Set a nested value on a document using a dot-notation path.
 * e.g. setNestedValue(doc, 'coaching.opening', value)
 * Creates intermediate objects if they don't exist.
 */
function setNestedValue(obj, path, value) {
  const parts = path.split('.')
  let current = obj
  for (let i = 0; i < parts.length - 1; i++) {
    if (current[parts[i]] == null || typeof current[parts[i]] !== 'object') {
      current[parts[i]] = {}
    }
    current = current[parts[i]]
  }
  current[parts[parts.length - 1]] = value
}

/**
 * Encrypt all configured fields in a document for a collection.
 *
 * @param {Object} doc - The document to encrypt (mutated in place)
 * @param {string} collection - The collection name
 * @param {string} tenantId - The tenant identifier
 * @param {Buffer} dek - 32-byte plaintext DEK
 * @param {number} kv - Key version
 * @returns {Object} - The same doc with encrypted fields
 */
export function encryptDoc(doc, collection, tenantId, dek, kv) {
  const fields = getEncryptedFields(collection)
  if (!fields.length) return doc

  for (const fieldPath of fields) {
    const value = getNestedValue(doc, fieldPath)
    // Skip undefined/null fields and already-encrypted envelopes
    if (value === undefined || value === null) continue
    if (isEncryptedEnvelope(value)) continue

    const aad = buildAad(tenantId, collection, fieldPath, kv)
    const envelope = encryptField(value, dek, kv, aad)
    setNestedValue(doc, fieldPath, envelope)
  }
  return doc
}

/**
 * Decrypt all encrypted fields in a document for a collection.
 *
 * @param {Object} doc - The document to decrypt (mutated in place)
 * @param {string} collection - The collection name
 * @param {string} tenantId - The tenant identifier
 * @param {Function} getDb - Async function returning MongoDB Db instance
 * @param {Set<string>} [projectedFields] - If provided, only decrypt fields in this set
 * @returns {Promise<Object>} - The same doc with decrypted fields
 */
export async function decryptDoc(doc, collection, tenantId, getDb, projectedFields) {
  const fields = getEncryptedFields(collection)
  if (!fields.length) return doc

  for (const fieldPath of fields) {
    // Skip fields excluded by projection
    if (projectedFields && !projectedFields.has(fieldPath)) {
      // Also check if a parent path is included (e.g., 'coaching' includes 'coaching.opening')
      const topLevel = fieldPath.split('.')[0]
      if (!projectedFields.has(topLevel)) continue
    }

    const value = getNestedValue(doc, fieldPath)
    if (!isEncryptedEnvelope(value)) continue

    const dek = await getTenantDekByVersion(tenantId, value.kv, getDb)
    const aad = buildAad(tenantId, collection, fieldPath, value.kv)
    try {
      const plainValue = decryptField(value, dek, aad)
      setNestedValue(doc, fieldPath, plainValue)
    } catch (err) {
      // AAD mismatch or corrupted data — log and leave the envelope in place
      console.error(`[crypto] decrypt failed for ${collection}.${fieldPath} tenant=${tenantId} kv=${value.kv}`, err.message)
    }
  }
  return doc
}

// ── MongoDB $set / $setOnInsert encryption helper ──────────────────────────

/**
 * Encrypt fields in a MongoDB update object ($set, $setOnInsert).
 * Handles both top-level keys and dot-notation paths.
 *
 * @param {Object} updateFields - The $set or $setOnInsert object
 * @param {string} collection - Collection name
 * @param {string} tenantId - Tenant identifier
 * @param {Buffer} dek - Plaintext DEK
 * @param {number} kv - Key version
 * @returns {Object} - The same updateFields with encrypted values
 */
export function encryptUpdateFields(updateFields, collection, tenantId, dek, kv) {
  const encFields = getEncryptedFields(collection)
  if (!encFields.length || !updateFields) return updateFields

  for (const [updateKey, value] of Object.entries(updateFields)) {
    if (value === undefined || value === null) continue
    if (isEncryptedEnvelope(value)) continue

    // Check if this update key matches a configured encrypted field.
    // Exact match: 'transcript' matches 'transcript'
    // Dot-notation match: 'coaching.opening' matches 'coaching.opening'
    // Parent match: 'coaching' as an update key means we need to encrypt
    //   sub-fields within the coaching object
    const exactMatch = encFields.includes(updateKey)
    if (exactMatch) {
      const aad = buildAad(tenantId, collection, updateKey, kv)
      updateFields[updateKey] = encryptField(value, dek, kv, aad)
      continue
    }

    // Check if any encrypted field starts with this key (parent object update)
    // e.g., updating 'coaching' when 'coaching.opening' is an encrypted field
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const encField of encFields) {
        if (encField.startsWith(updateKey + '.')) {
          const subPath = encField.slice(updateKey.length + 1)
          const subValue = getNestedValue(value, subPath)
          if (subValue !== undefined && subValue !== null && !isEncryptedEnvelope(subValue)) {
            const aad = buildAad(tenantId, collection, encField, kv)
            setNestedValue(value, subPath, encryptField(subValue, dek, kv, aad))
          }
        }
      }
    }
  }
  return updateFields
}
