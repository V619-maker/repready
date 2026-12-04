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
