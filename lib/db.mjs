/**
 * Database connection + index management for RepReady.
 *
 * Usage:
 *   import { getDb } from '@/lib/db.mjs'
 *   const db = await getDb()
 *
 * On first connection the module:
 *  1. Creates a MongoClient with sensible timeouts + pool config
 *  2. Calls ensureIndexes() once (idempotent — createIndex is a no-op if already exists)
 *  3. Caches the client for subsequent calls
 *
 * If the cached connection goes stale (e.g. Atlas M0 pause), the next
 * getDb() call detects the failure and reconnects automatically.
 */

import { MongoClient } from 'mongodb'
import { runMigrations } from './migrations.mjs'
import {
  isEncryptionEnabled, isEncryptedEnvelope, getEncryptedFields,
  getTenantDek, encryptDoc, encryptUpdateFields, decryptDoc,
} from './crypto.mjs'

// ── Connection state ──────────────────────────────────────────────────────
let cachedClient = null
let indexesEnsured = false
let migrationsRun = false

// ── Connection options ────────────────────────────────────────────────────
// Atlas M0 (free tier) can auto-pause after inactivity. These timeouts
// prevent hanging requests while still giving the cluster time to wake.
const CLIENT_OPTIONS = {
  // How long to wait for a suitable server before erroring
  serverSelectionTimeoutMS: 10_000,
  // How long to wait for a connection from the pool
  waitQueueTimeoutMS: 10_000,
  // Socket-level timeout for individual operations
  socketTimeoutMS: 30_000,
  // Connection pool — M0 supports up to 500 connections but we keep it modest
  // since Vercel serverless can spin up many concurrent functions
  maxPoolSize: 10,
  minPoolSize: 0,
  // How long an idle connection stays in the pool before being closed
  maxIdleTimeMS: 60_000,
  // Retry on transient network errors (default true, but explicit)
  retryWrites: true,
  retryReads: true,
}

// ── Index definitions ─────────────────────────────────────────────────────
// Each entry: { collection, index, options? }
// createIndex is idempotent — if the index already exists, it's a no-op.
const INDEXES = [
  // ── sessions (most queried collection) ──────────────────────────────
  // Dashboard, analytics, assignment rules: find({ orgId }).sort({ createdAt: -1 })
  { collection: 'sessions', index: { orgId: 1, createdAt: -1 } },
  // My-stats, rep-memory: find({ userEmail }).sort({ createdAt: -1 })
  { collection: 'sessions', index: { userEmail: 1, createdAt: -1 } },
  // Assignment session lookup: find({ orgId, userEmail })
  { collection: 'sessions', index: { orgId: 1, userEmail: 1 } },
  // sync-deal-outcomes cron: find({ crmDealId })
  { collection: 'sessions', index: { crmDealId: 1 }, options: { sparse: true } },

  // ── productDocs ─────────────────────────────────────────────────────
  // Product docs listing: find({ workspaceId })
  { collection: 'productDocs', index: { workspaceId: 1 } },

  // ── scenarios ───────────────────────────────────────────────────────
  // Scenarios listing: find({ workspaceId })
  { collection: 'scenarios', index: { workspaceId: 1 } },

  // ── assignments ─────────────────────────────────────────────────────
  // Assignment listing: find({ orgId }).sort({ createdAt: -1 })
  { collection: 'assignments', index: { orgId: 1, createdAt: -1 } },
  // Practice-reminders cron: find({ dueDate in range })
  { collection: 'assignments', index: { dueDate: 1 }, options: { sparse: true } },

  // ── assignmentRules ─────────────────────────────────────────────────
  // Auto-assignment rules: find({ orgId, enabled: true })
  { collection: 'assignmentRules', index: { orgId: 1, enabled: 1 } },

  // ── realCalls ───────────────────────────────────────────────────────
  // Real call lookup by user: find({ userEmail })
  { collection: 'realCalls', index: { userEmail: 1 } },
  // Real call lookup by id: findOne({ id })
  { collection: 'realCalls', index: { id: 1 }, options: { unique: true } },

  // ── scoreResults ────────────────────────────────────────────────────
  // Score lookup: find({ sessionId })
  { collection: 'scoreResults', index: { sessionId: 1 } },

  // ── auditLogs ───────────────────────────────────────────────────────
  // Audit log queries by org + time: find({ orgId }).sort({ ts: -1 })
  { collection: 'auditLogs', index: { orgId: 1, ts: -1 } },

  // ── workspaceSettings ───────────────────────────────────────────────
  // sync-deal-outcomes cron: find({ 'crm.provider': { $exists: true } })
  { collection: 'workspaceSettings', index: { 'crm.provider': 1 }, options: { sparse: true } },
]

// ── ensureIndexes ─────────────────────────────────────────────────────────
/**
 * Create all application indexes. Safe to call multiple times — skips
 * after first successful run, and createIndex itself is idempotent.
 */
async function ensureIndexes(db) {
  if (indexesEnsured) return

  const results = { created: 0, existed: 0, failed: 0 }

  for (const { collection, index, options } of INDEXES) {
    try {
      await db.collection(collection).createIndex(index, options || {})
      results.created++
    } catch (err) {
      // Code 85 = IndexOptionsConflict (index exists with different options)
      // Code 86 = IndexKeySpecsConflict
      if (err.code === 85 || err.code === 86) {
        results.existed++
      } else {
        // Log but don't block startup — indexes are performance, not correctness
        console.warn(`[db] Failed to create index on ${collection}:`, err.message)
        results.failed++
      }
    }
  }

  indexesEnsured = true

  if (results.created > 0 || results.failed > 0) {
    console.log(`[db] Indexes: ${results.created} created, ${results.existed} existed, ${results.failed} failed`)
  }
}

// ── getDb ──────────────────────────────────────────────────────────────────
/**
 * Returns the application database, creating and caching the connection
 * on first call. If the cached connection is dead, reconnects automatically.
 */
export async function getDb() {
  if (cachedClient) {
    // Quick health check — ping is the cheapest round-trip to Atlas
    try {
      await cachedClient.db('admin').command({ ping: 1 })
    } catch {
      // Connection went stale (Atlas M0 pause, network blip, etc.)
      console.warn('[db] Cached connection stale, reconnecting...')
      try { cachedClient.close() } catch { /* ignore close errors */ }
      cachedClient = null
      indexesEnsured = false
      migrationsRun = false
    }
  }

  if (!cachedClient) {
    const url = process.env.MONGO_URL
    if (!url) {
      throw new Error('[db] MONGO_URL environment variable is not set')
    }
    const client = new MongoClient(url, CLIENT_OPTIONS)
    await client.connect()
    cachedClient = client

    // Create indexes on first connection (idempotent)
    const db = client.db(process.env.DB_NAME || 'repready')
    await ensureIndexes(db)

    // Run pending migrations on first connection (idempotent)
    if (!migrationsRun) {
      try {
        const migResult = await runMigrations(db)
        if (migResult.applied.length > 0) {
          console.log(`[db] Migrations: ${migResult.applied.length} applied, ${migResult.skipped.length} skipped`)
        }
        migrationsRun = true
      } catch (err) {
        // Log but don't block startup — migrations are schema polish, not correctness
        console.warn('[db] Migration run failed:', err.message)
      }
    }

    return db
  }

  return cachedClient.db(process.env.DB_NAME || 'repready')
}

// ── dbWrite helper ────────────────────────────────────────────────────────
/**
 * Wraps a MongoDB write operation with error handling and retry logic.
 * Use for all write operations (insertOne, updateOne, deleteMany, etc.)
 *
 * @param {Function} writeFn - async function that receives `db` and performs the write
 * @param {string} [label] - optional label for error logging (e.g. 'sessions.insertOne')
 * @returns {Promise<any>} - the result of the write operation
 * @throws {Error} - rethrows after logging, so callers can still catch
 *
 * Usage:
 *   const result = await dbWrite(
 *     async (db) => db.collection('sessions').insertOne(doc),
 *     'sessions.insertOne'
 *   )
 */
export async function dbWrite(writeFn, label = 'unknown') {
  const db = await getDb()
  try {
    return await writeFn(db)
  } catch (err) {
    console.error(`[db] Write failed (${label}):`, err.message)
    // If it's a network error, invalidate the cached connection so the
    // next call reconnects
    if (isNetworkError(err)) {
      console.warn(`[db] Network error detected, will reconnect on next call`)
      try { cachedClient?.close() } catch { /* ignore */ }
      cachedClient = null
      indexesEnsured = false
      migrationsRun = false
    }
    throw err
  }
}

// ── dbRead helper ─────────────────────────────────────────────────────────
/**
 * Wraps a MongoDB read operation with error handling and connection recovery.
 * Use for all read operations (findOne, find().toArray(), aggregate, etc.)
 *
 * On network errors, invalidates the cached connection so the next call
 * reconnects automatically — prevents cascading failures where a stale
 * connection poisons every subsequent request.
 *
 * @param {Function} readFn - async function that receives `db` and performs the read
 * @param {string} [label] - optional label for error logging (e.g. 'sessions.findOne')
 * @returns {Promise<any>} - the result of the read operation
 * @throws {Error} - rethrows after logging, so callers can still catch
 *
 * Usage:
 *   const session = await dbRead(
 *     async (db) => db.collection('sessions').findOne({ _id: id }),
 *     'sessions.findOne'
 *   )
 */
export async function dbRead(readFn, label = 'unknown') {
  const db = await getDb()
  try {
    return await readFn(db)
  } catch (err) {
    console.error(`[db] Read failed (${label}):`, err.message)
    if (isNetworkError(err)) {
      console.warn(`[db] Network error on read, will reconnect on next call`)
      try { cachedClient?.close() } catch { /* ignore */ }
      cachedClient = null
      indexesEnsured = false
      migrationsRun = false
    }
    throw err
  }
}

// ── dbQuery helper ────────────────────────────────────────────────────────
/**
 * Convenience wrapper for the most common read pattern:
 *   getDb → sanitize filter → find with timeout → toArray or findOne
 *
 * Combines dbRead + mongo-sanitize + withTimeout into a single call.
 *
 * @param {string} collectionName - MongoDB collection name
 * @param {Object} filter - Query filter (will be sanitized)
 * @param {Object} [opts] - Options:
 *   @param {boolean}  [opts.one=false]      - true for findOne, false for find().toArray()
 *   @param {Object}   [opts.sort]           - Sort specification
 *   @param {number}   [opts.limit]          - Max documents to return
 *   @param {Object}   [opts.projection]     - Field projection
 *   @param {number}   [opts.timeoutMs]      - Custom timeout (default: DEFAULT_QUERY_TIMEOUT_MS)
 *   @param {string}   [opts.label]          - Error log label (default: derived from args)
 * @returns {Promise<any>} - Document(s) found
 *
 * Usage:
 *   // findOne
 *   const session = await dbQuery('sessions', { _id: id }, { one: true })
 *
 *   // find with sort + limit
 *   const recent = await dbQuery('sessions', { orgId }, {
 *     sort: { createdAt: -1 },
 *     limit: 50,
 *   })
 *
 *   // with projection (only return specific fields)
 *   const names = await dbQuery('sessions', { orgId }, {
 *     projection: { userEmail: 1, createdAt: 1 },
 *   })
 */
export async function dbQuery(collectionName, filter, opts = {}) {
  const {
    one = false,
    count = false,
    sort,
    skip,
    limit,
    projection,
    timeoutMs,
    skipScopeCheck,
    label = `${collectionName}.${count ? 'count' : (one ? 'findOne' : 'find')}`,
  } = opts

  // Lazy-import sanitize to avoid circular dependencies
  const { sanitize: sanitizeFn } = await import('./sanitize.mjs')
  const cleanFilter = sanitizeFn(filter) || {}

  // Enforce tenant scope — prevents cross-tenant data leaks
  enforceTenantScope(collectionName, cleanFilter, opts)

  const result = await dbRead(async (db) => {
    const col = db.collection(collectionName)

    if (count) {
      return col.countDocuments(cleanFilter, {
        maxTimeMS: timeoutMs || 5_000,
      })
    }

    if (one) {
      return col.findOne(cleanFilter, {
        projection,
        maxTimeMS: timeoutMs || 5_000,
      })
    }

    let cursor = col.find(cleanFilter, {
      projection,
      maxTimeMS: timeoutMs || 5_000,
    })
    if (sort) cursor = cursor.sort(sort)
    if (typeof skip === 'number' && skip > 0) cursor = cursor.skip(skip)
    if (limit) cursor = cursor.limit(limit)
    return cursor.toArray()
  }, label)

  // ── Decrypt encrypted fields ──────────────────────────────────────────
  // Always attempt decryption if the collection has encrypted fields and
  // the returned docs contain encrypted envelopes (regardless of ENCRYPTION_ENABLED).
  const encFields = getEncryptedFields(collectionName)
  if (!count && encFields.length > 0 && result) {
    // Only build an inclusion filter set when projection explicitly includes fields.
    // Exclusion projections like { _id: 0 } mean "all other fields included" -> null.
    let projectedFields = null
    if (projection && typeof projection === 'object') {
      const included = Object.entries(projection)
        .filter(([k, v]) => k !== '_id' && Boolean(v))
        .map(([k]) => k)
      if (included.length > 0) {
        projectedFields = new Set(included)
      }
    }

    if (one) {
      // Single document
      const tenantId = resolveTenantId(collectionName, result)
      if (tenantId) {
        await decryptDoc(result, collectionName, tenantId, getDb, projectedFields)
      }
    } else if (Array.isArray(result)) {
      // Array of documents
      for (const doc of result) {
        const tenantId = resolveTenantId(collectionName, doc)
        if (tenantId) {
          await decryptDoc(doc, collectionName, tenantId, getDb, projectedFields)
        }
      }
    }
  }

  return result
}

// ── dbMutate helper ──────────────────────────────────────────────────────
/**
 * Structured MongoDB write helper with tenant-scope enforcement.
 * Like dbQuery but for writes — enforces the same scope rules on the
 * filter/document before any mutation reaches the database.
 *
 * Supported operations: insertOne, updateOne, updateMany, deleteOne, deleteMany
 *
 * @param {string} collectionName - MongoDB collection name
 * @param {string} operation - 'insertOne' | 'updateOne' | 'updateMany' | 'deleteOne' | 'deleteMany'
 * @param {Object} filterOrDoc - For inserts: the document. For updates/deletes: the filter.
 * @param {Object} [updateOrOpts] - For updates: the update object. For inserts/deletes: options.
 * @param {Object} [opts] - { skipScopeCheck, label }
 * @returns {Promise<any>} - MongoDB operation result
 *
 * Usage:
 *   // insertOne
 *   await dbMutate('sessions', 'insertOne', { orgId, userEmail, ... })
 *
 *   // updateOne
 *   await dbMutate('sessions', 'updateOne', { orgId, _id: id }, { $set: { status: 'done' } })
 *
 *   // deleteMany
 *   await dbMutate('sessions', 'deleteMany', { orgId, userEmail })
 */
export async function dbMutate(collectionName, operation, filterOrDoc, updateOrOpts, opts = {}) {
  const { sanitize: sanitizeFn } = await import('./sanitize.mjs')

  // For inserts, the "filter" is actually the document — check its scope keys
  const isInsert = operation === 'insertOne'
  const scopeTarget = sanitizeFn(filterOrDoc) || {}

  // Enforce tenant scope on the filter (or document for inserts).
  // Inserts must ALWAYS carry the primary tenant key — ID_ONLY_BYPASS
  // is not allowed because encryption needs the tenant key to select the DEK.
  enforceTenantScope(collectionName, scopeTarget, { ...opts, _isInsert: isInsert })

  const label = opts.label || `${collectionName}.${operation}`
  // Forward MongoDB-native options (upsert, session, etc.)
  const mongoOpts = {}
  if (opts.upsert) mongoOpts.upsert = true
  if (opts.session) mongoOpts.session = opts.session

  return dbWrite(async (db) => {
    const col = db.collection(collectionName)

    // ── Encrypt fields if enabled ─────────────────────────────────────
    const encFields = getEncryptedFields(collectionName)
    const shouldEncrypt = isEncryptionEnabled() && encFields.length > 0

    if (shouldEncrypt && isInsert) {
      // Deep-clone to avoid mutating the caller's object
      const docToInsert = structuredClone(filterOrDoc)
      const tenantId = resolveTenantId(collectionName, docToInsert)
      if (tenantId) {
        const { dek, kv } = await getTenantDek(tenantId, getDb)
        encryptDoc(docToInsert, collectionName, tenantId, dek, kv)
      }
      return col.insertOne(docToInsert, mongoOpts)
    }

    if (shouldEncrypt && (operation === 'updateOne' || operation === 'updateMany') && updateOrOpts) {
      const update = structuredClone(updateOrOpts)
      // Resolve tenantId — try filter first, then pre-lookup the doc
      let tenantId = resolveTenantId(collectionName, scopeTarget)
      if (!tenantId && operation === 'updateOne') {
        // ID_ONLY_BYPASS: filter has only 'id' or '_id', need to fetch the doc
        const existingOpts = {
          projection: { orgId: 1, workspaceId: 1, userEmail: 1, _id: 1 },
          maxTimeMS: 5_000,
        }
        if (mongoOpts.session) existingOpts.session = mongoOpts.session
        const existing = await col.findOne(scopeTarget, existingOpts)
        if (existing) tenantId = resolveTenantId(collectionName, existing)
      }
      if (tenantId) {
        const { dek, kv } = await getTenantDek(tenantId, getDb)
        if (update.$set) encryptUpdateFields(update.$set, collectionName, tenantId, dek, kv)
        if (update.$setOnInsert) encryptUpdateFields(update.$setOnInsert, collectionName, tenantId, dek, kv)
      }
      return operation === 'updateOne'
        ? col.updateOne(scopeTarget, update, mongoOpts)
        : col.updateMany(scopeTarget, update, mongoOpts)
    }

    switch (operation) {
      case 'insertOne':
        return col.insertOne(filterOrDoc, mongoOpts)
      case 'updateOne':
        return col.updateOne(scopeTarget, updateOrOpts, mongoOpts)
      case 'updateMany':
        return col.updateMany(scopeTarget, updateOrOpts, mongoOpts)
      case 'deleteOne':
        return col.deleteOne(scopeTarget)
      case 'deleteMany':
        return col.deleteMany(scopeTarget)
      default:
        throw new Error(`[db] dbMutate: unsupported operation "${operation}"`)
    }
  }, label)
}

// ── Tenant-scope enforcement ─────────────────────────────────────────────
// Collections that MUST include a scope key in every query to prevent
// cross-tenant data leaks. If a collection is listed here, dbQuery will
// throw if the filter is missing that key.
//
// 'workspaceId' collections: data partitioned by workspace
// 'orgId' collections: data partitioned by organization
// '_id' collections: singleton docs keyed by workspaceId as _id
// 'userEmail' collections: data partitioned by user
//
// Collections NOT listed here (e.g. _migrations, creditLocks) are
// considered global/system collections with no tenant scope requirement.

const TENANT_SCOPE = {
  // workspace-scoped
  productDocs:        'workspaceId',
  scenarios:          'workspaceId',
  webhookEvents:      'workspaceId',
  // org-scoped
  sessions:           'orgId',
  assignments:        'orgId',
  assignmentRules:    'orgId',
  auditLogs:          'orgId',
  lmsConfig:          'orgId',
  scoreResults:       'orgId',
  // singleton docs keyed by orgId as _id (same pattern as workspaceSettings)
  orgCriteria:        '_id',
  orgSettings:        '_id',
  ssoConfig:          '_id',
  // singleton docs keyed by workspaceId as _id
  workspaceSettings:  '_id',
  // user-scoped
  realCalls:          'userEmail',
}

// ── Canonical tenant-id resolution for encryption ───────────────────────
//
// resolveTenantId(collection, filterOrDoc) returns the single string that
// identifies the tenant for envelope-encryption DEK selection. The map
// below defines which field holds that value for each collection.
//
// For _id-keyed singletons, the _id IS the tenant-id — but it may be
// either an orgId (orgCriteria, orgSettings, ssoConfig) or a workspaceId
// (workspaceSettings). The map preserves this distinction so the encryption
// layer picks the right per-tenant DEK.
//
// NOTE on workspaceId vs orgId: for company-email users they are identical
// (both = email domain). For free-email users (gmail.com etc.) they DIFFER:
//   orgId       = "gmail.com"            (shared by ALL Gmail users — unsafe for isolation)
//   workspaceId = "personal:<clerkUserId>"  (unique per user)
// This means workspace-scoped collections (productDocs, scenarios, webhookEvents,
// workspaceSettings) correctly isolate free-email users, while org-scoped
// collections (sessions, assignments, etc.) share a "gmail.com" DEK — which
// matches the existing tenancy model (all Gmail users share scoring data).
//
// ENCRYPTION FIX (Sprint 107): For sessions, scoreResults, and realCalls,
// we PREFER workspaceId when present. For company-email users workspaceId
// === orgId (the domain), so there's no change. For free-email users
// workspaceId = "personal:<userId>" which gives them an isolated DEK
// instead of sharing the "gmail.com" DEK with every Gmail user.

const TENANT_ID_FIELD = {
  // workspace-scoped — tenantId = workspaceId
  productDocs:        'workspaceId',
  scenarios:          'workspaceId',
  webhookEvents:      'workspaceId',
  workspaceSettings:  '_id',          // _id IS the workspaceId
  // org-scoped — tenantId = orgId
  assignments:        'orgId',
  assignmentRules:    'orgId',
  auditLogs:          'orgId',
  lmsConfig:          'orgId',
  orgCriteria:        '_id',          // _id IS the orgId
  orgSettings:        '_id',          // _id IS the orgId
  ssoConfig:          '_id',          // _id IS the orgId
  // org-scoped but prefer workspaceId for free-email DEK isolation
  sessions:           'orgId',
  scoreResults:       'orgId',
  // user-scoped but prefer workspaceId for free-email DEK isolation
  realCalls:          'userEmail',
}

// Collections where resolveTenantId should prefer workspaceId over the
// primary field when workspaceId is present. This isolates free-email
// users (gmail.com) with personal:<userId> DEKs.
const PREFER_WORKSPACE_ID = new Set(['sessions', 'scoreResults', 'realCalls'])

/**
 * Resolve the canonical tenant-id for encryption DEK selection.
 *
 * @param {string} collectionName - MongoDB collection name
 * @param {Object} filterOrDoc - The query filter or insert document
 * @returns {string|null} - The tenant-id string, or null if the collection
 *   is not tenant-scoped or the required field is missing/invalid.
 */
export function resolveTenantId(collectionName, filterOrDoc) {
  const field = TENANT_ID_FIELD[collectionName]
  if (!field) return null  // Not a tenant-scoped collection

  // For sessions/scoreResults/realCalls: prefer workspaceId when present.
  // Company-email users: workspaceId === orgId (domain), so no change.
  // Free-email users: workspaceId = "personal:<userId>" — isolated DEK.
  if (PREFER_WORKSPACE_ID.has(collectionName)) {
    const wsId = filterOrDoc?.workspaceId
    if (typeof wsId === 'string' && wsId.length > 0) return wsId
  }

  const value = filterOrDoc?.[field]
  if (typeof value === 'string' && value.length > 0) return value
  return null
}

// Some queries legitimately use an additional key alongside the primary
// scope key (e.g. querying sessions by userEmail within an org).
// These keys are allowed as ADDITIONAL filters — the primary scope key
// (orgId/workspaceId) is ALWAYS required unless skipScopeCheck is set.
// Exception: lookups by document 'id' (ObjectId) are inherently unique
// and don't need the scope key.
const ID_ONLY_BYPASS = {
  sessions:      ['id'],
  realCalls:     ['id'],
  scoreResults:  ['id'],
  webhookEvents: ['id'],
}

/**
 * Validates that a filter contains the required tenant-scope key
 * for the given collection. Throws if enforcement fails.
 *
 * @param {string} collectionName
 * @param {Object} filter - the sanitized query filter
 * @param {Object} opts - dbQuery options (checked for skipScopeCheck)
 */
/**
 * Validates that a scope key value is a truthy, non-object scalar.
 * Rejects: undefined, null, "", 0, false, and plain objects (Mongo operators
 * like {$ne: null} or {$in: [...]}).
 */
function isValidScopeValue(value) {
  if (!value) return false                    // undefined, null, "", 0, false
  if (typeof value === 'object') return false // blocks {$ne:null}, {$in:[...]}, arrays
  return true                                // strings, non-zero numbers — valid
}

function enforceTenantScope(collectionName, filter, opts) {
  // Escape hatch for system/admin queries (must be explicit)
  if (opts.skipScopeCheck === true) return

  const requiredKey = TENANT_SCOPE[collectionName]
  if (!requiredKey) return  // Not a scoped collection

  // Allow lookups by unique document id (ObjectId) without scope key —
  // but NOT for inserts: every insert must carry the primary tenant key
  // so the encryption layer knows which per-tenant DEK to use.
  const idKeys = ID_ONLY_BYPASS[collectionName]
  if (!opts._isInsert && idKeys && idKeys.some((k) => isValidScopeValue(filter[k]))) return

  // Primary scope key MUST be present with a valid value
  if (!isValidScopeValue(filter[requiredKey])) {
    throw new Error(
      `[db] Tenant scope violation: query on "${collectionName}" requires ` +
      `"${requiredKey}" in the filter with a truthy scalar value` +
      (idKeys && !opts._isInsert ? ` (or one of: ${idKeys.join(', ')} for direct lookups)` : '') +
      `. Pass { skipScopeCheck: true } only for system/admin queries.`
    )
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

function isNetworkError(err) {
  const networkCodes = new Set([
    'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE',
    'EHOSTUNREACH', 'ENETUNREACH',
  ])
  if (networkCodes.has(err.code)) return true
  // MongoDB driver topology errors
  if (err.name === 'MongoNetworkError' || err.name === 'MongoServerSelectionError') return true
  return false
}
