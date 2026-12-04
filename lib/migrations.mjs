/**
 * Schema Validation & Migration System for RepReady
 *
 * Lightweight migration runner that:
 * 1. Tracks applied migrations in a `_migrations` collection
 * 2. Applies MongoDB JSON Schema validation to collections via collMod
 * 3. Runs data migrations (backfills, renames, cleanups)
 *
 * Each migration is a plain object:
 *   { id: 'YYYYMMDD_NNN_description', up: async (db) => { ... } }
 *
 * Migrations run in id order and are idempotent — a migration that has
 * already been recorded is skipped. The system uses a simple lock
 * (findOneAndUpdate with upsert) to prevent concurrent runs.
 *
 * Usage:
 *   import { runMigrations } from '@/lib/migrations.mjs'
 *   const db = await getDb()
 *   const result = await runMigrations(db)
 */

// ── Migration definitions ────────────────────────────────────────────────
// Add new migrations to the end of this array. Never remove or reorder
// existing entries — the id is the permanent record of what ran.

const MIGRATIONS = [
  // ── 001: Add JSON Schema validation to sessions ────────────────────
  {
    id: '20241201_001_sessions_schema',
    description: 'Add JSON Schema validation to sessions collection',
    async up(db) {
      await applySchemaValidation(db, 'sessions', {
        bsonType: 'object',
        required: ['id', 'orgId', 'userEmail', 'createdAt'],
        properties: {
          id: { bsonType: 'string', description: 'Unique session identifier' },
          orgId: { bsonType: 'string', description: 'Organization/workspace ID' },
          userEmail: { bsonType: 'string', description: 'Email of the rep who practiced' },
          createdAt: { bsonType: 'string', description: 'ISO timestamp of session creation' },
          scenario: { bsonType: 'string', description: 'Scenario name or ID' },
          duration: { bsonType: ['int', 'double', 'null'], description: 'Call duration in seconds' },
          finalScore: { bsonType: ['int', 'double', 'null'], description: 'Overall AI score (0-100)' },
          dimensions: { bsonType: ['object', 'null'], description: 'Per-dimension scoring breakdown' },
          transcript: { bsonType: ['array', 'null'], description: 'Conversation transcript' },
          crmDealId: { bsonType: ['string', 'null'], description: 'Linked CRM deal ID' },
        },
      })
    },
  },

  // ── 002: Add JSON Schema validation to realCalls ───────────────────
  {
    id: '20241201_002_realCalls_schema',
    description: 'Add JSON Schema validation to realCalls collection',
    async up(db) {
      await applySchemaValidation(db, 'realCalls', {
        bsonType: 'object',
        required: ['id', 'userEmail', 'createdAt'],
        properties: {
          id: { bsonType: 'string', description: 'Unique real-call identifier' },
          userEmail: { bsonType: 'string', description: 'Email of the rep' },
          orgId: { bsonType: 'string', description: 'Organization ID' },
          createdAt: { bsonType: 'string', description: 'ISO timestamp' },
          source: { bsonType: ['string', 'null'], description: 'Import source (gong, manual, etc.)' },
          transcript: { bsonType: ['array', 'string', 'null'], description: 'Call transcript' },
          analysis: { bsonType: ['object', 'null'], description: 'AI analysis results' },
        },
      })
    },
  },

  // ── 003: Add JSON Schema validation to scoreResults ────────────────
  {
    id: '20241201_003_scoreResults_schema',
    description: 'Add JSON Schema validation to scoreResults collection',
    async up(db) {
      await applySchemaValidation(db, 'scoreResults', {
        bsonType: 'object',
        required: ['sessionId', 'orgId'],
        properties: {
          sessionId: { bsonType: 'string', description: 'Reference to sessions.id' },
          orgId: { bsonType: 'string', description: 'Organization ID' },
          userEmail: { bsonType: ['string', 'null'], description: 'Email of the scored rep' },
          overall: { bsonType: ['int', 'double', 'null'], description: 'Overall score 0-100' },
          scores: { bsonType: ['object', 'null'], description: 'Per-dimension scores' },
          createdAt: { bsonType: 'string', description: 'ISO timestamp' },
        },
      })
    },
  },

  // ── 004: Add JSON Schema validation to auditLogs ───────────────────
  {
    id: '20241201_004_auditLogs_schema',
    description: 'Add JSON Schema validation to auditLogs collection',
    async up(db) {
      await applySchemaValidation(db, 'auditLogs', {
        bsonType: 'object',
        required: ['orgId', 'action', 'actor', 'ts'],
        properties: {
          orgId: { bsonType: 'string', description: 'Organization ID' },
          action: { bsonType: 'string', description: 'Action type (e.g. criteria.update)' },
          actor: { bsonType: 'string', description: 'Email of who performed the action' },
          ts: { bsonType: 'string', description: 'ISO timestamp' },
          detail: { bsonType: ['object', 'string', 'null'], description: 'Action details' },
        },
      })
    },
  },

  // ── 005: Add JSON Schema validation to workspaceSettings ───────────
  {
    id: '20241201_005_workspaceSettings_schema',
    description: 'Add JSON Schema validation to workspaceSettings collection',
    async up(db) {
      await applySchemaValidation(db, 'workspaceSettings', {
        bsonType: 'object',
        required: ['_id'],
        properties: {
          _id: { bsonType: 'string', description: 'Workspace/org ID (also the doc key)' },
          updatedAt: { bsonType: ['string', 'null'], description: 'ISO timestamp' },
          updatedBy: { bsonType: ['string', 'null'], description: 'Admin email' },
          docsEnabled: { bsonType: ['bool', 'null'], description: 'Product docs feature toggle' },
          webhookUrl: { bsonType: ['string', 'null'], description: 'Outgoing webhook URL' },
          retention: { bsonType: ['object', 'null'], description: 'Custom retention overrides' },
        },
      })
    },
  },

  // ── 006: Add JSON Schema validation to assignments ─────────────────
  {
    id: '20241201_006_assignments_schema',
    description: 'Add JSON Schema validation to assignments collection',
    async up(db) {
      await applySchemaValidation(db, 'assignments', {
        bsonType: 'object',
        required: ['id', 'orgId', 'repEmail'],
        properties: {
          id: { bsonType: 'string', description: 'Unique assignment ID' },
          orgId: { bsonType: 'string', description: 'Organization ID' },
          repEmail: { bsonType: 'string', description: 'Assigned rep email' },
          scenarioId: { bsonType: ['string', 'null'], description: 'Target scenario' },
          dueDate: { bsonType: ['string', 'null'], description: 'ISO date when due' },
          status: { bsonType: ['string', 'null'], description: 'pending|completed|overdue' },
          createdAt: { bsonType: 'string', description: 'ISO timestamp' },
          createdBy: { bsonType: ['string', 'null'], description: 'Manager who created it' },
        },
      })
    },
  },

  // ── 007: Backfill missing createdAt on old documents ───────────────
  {
    id: '20241201_007_backfill_createdAt',
    description: 'Backfill createdAt on documents that are missing it',
    async up(db) {
      const collections = ['sessions', 'realCalls', 'scoreResults', 'assignments']
      const fallbackDate = '2024-01-01T00:00:00.000Z' // safe fallback for pre-existing data

      for (const colName of collections) {
        const result = await db.collection(colName).updateMany(
          { createdAt: { $exists: false } },
          { $set: { createdAt: fallbackDate } }
        )
        if (result.modifiedCount > 0) {
          console.log(`[migration] Backfilled createdAt on ${result.modifiedCount} ${colName} docs`)
        }
      }
    },
  },
]

// ── Migration runner ─────────────────────────────────────────────────────

const MIGRATIONS_COLLECTION = '_migrations'
const LOCK_ID = 'migration_lock'
const LOCK_TIMEOUT_MS = 5 * 60 * 1000 // 5 minutes

/**
 * Run all pending migrations in order. Safe to call multiple times —
 * already-applied migrations are skipped.
 *
 * @param {import('mongodb').Db} db
 * @returns {Promise<{ applied: string[], skipped: string[], failed: string[] }>}
 */
export async function runMigrations(db) {
  const result = { applied: [], skipped: [], failed: [] }
  const migCol = db.collection(MIGRATIONS_COLLECTION)

  // Acquire a simple advisory lock to prevent concurrent migration runs
  const lockAcquired = await acquireLock(migCol)
  if (!lockAcquired) {
    console.warn('[migration] Another migration is running, skipping')
    return { ...result, skipped: MIGRATIONS.map(m => m.id) }
  }

  try {
    // Get list of already-applied migrations
    const applied = await migCol.find({ _id: { $ne: LOCK_ID } }).toArray()
    const appliedIds = new Set(applied.map(m => m._id))

    for (const migration of MIGRATIONS) {
      if (appliedIds.has(migration.id)) {
        result.skipped.push(migration.id)
        continue
      }

      try {
        console.log(`[migration] Running: ${migration.id} — ${migration.description}`)
        const startTime = Date.now()
        await migration.up(db)
        const durationMs = Date.now() - startTime

        // Record successful migration
        await migCol.insertOne({
          _id: migration.id,
          description: migration.description,
          appliedAt: new Date().toISOString(),
          durationMs,
        })

        result.applied.push(migration.id)
        console.log(`[migration] ✓ ${migration.id} (${durationMs}ms)`)
      } catch (err) {
        console.error(`[migration] ✗ ${migration.id} failed:`, err.message)
        result.failed.push(migration.id)
        // Stop on first failure — don't apply later migrations that may depend on this one
        break
      }
    }
  } finally {
    await releaseLock(migCol)
  }

  return result
}

/**
 * Get migration status — which have been applied, which are pending.
 *
 * @param {import('mongodb').Db} db
 * @returns {Promise<{ total: number, applied: object[], pending: string[] }>}
 */
export async function getMigrationStatus(db) {
  const migCol = db.collection(MIGRATIONS_COLLECTION)
  const applied = await migCol.find({ _id: { $ne: LOCK_ID } }).toArray()
  const appliedIds = new Set(applied.map(m => m._id))

  return {
    total: MIGRATIONS.length,
    applied: applied.map(m => ({
      id: m._id,
      description: m.description,
      appliedAt: m.appliedAt,
      durationMs: m.durationMs,
    })),
    pending: MIGRATIONS.filter(m => !appliedIds.has(m.id)).map(m => m.id),
  }
}

// ── Schema validation helper ─────────────────────────────────────────────

/**
 * Apply JSON Schema validation to a collection using collMod.
 * Uses 'warn' validationLevel so existing invalid docs aren't rejected
 * on read — only new writes are validated.
 *
 * @param {import('mongodb').Db} db
 * @param {string} collectionName
 * @param {object} schema - MongoDB JSON Schema ($jsonSchema format)
 */
async function applySchemaValidation(db, collectionName, schema) {
  try {
    // Ensure collection exists before applying collMod
    const collections = await db.listCollections({ name: collectionName }).toArray()
    if (collections.length === 0) {
      await db.createCollection(collectionName)
    }

    await db.command({
      collMod: collectionName,
      validator: { $jsonSchema: schema },
      // 'warn' logs validation failures but doesn't reject writes
      // This prevents breaking existing data while enforcing on new writes
      validationLevel: 'moderate',
      validationAction: 'warn',
    })
  } catch (err) {
    // M0 free tier may not support collMod with validators — handle gracefully
    if (err.codeName === 'CommandNotSupportedOnView' || err.code === 72) {
      console.warn(`[migration] Schema validation not supported for ${collectionName} (view)`)
    } else {
      throw err
    }
  }
}

// ── Lock helpers ─────────────────────────────────────────────────────────

async function acquireLock(migCol) {
  const now = new Date()
  try {
    const result = await migCol.findOneAndUpdate(
      {
        _id: LOCK_ID,
        $or: [
          { locked: false },
          { locked: { $exists: false } },
          // Stale lock — another process crashed without releasing
          { lockedAt: { $lt: new Date(now.getTime() - LOCK_TIMEOUT_MS) } },
        ],
      },
      {
        $set: { locked: true, lockedAt: now },
      },
      { upsert: true, returnDocument: 'after' }
    )
    return !!result
  } catch (err) {
    // Duplicate key = another process just acquired it
    if (err.code === 11000) return false
    throw err
  }
}

async function releaseLock(migCol) {
  try {
    await migCol.updateOne(
      { _id: LOCK_ID },
      { $set: { locked: false, releasedAt: new Date() } }
    )
  } catch (err) {
    console.error('[migration] Failed to release lock:', err.message)
  }
}
