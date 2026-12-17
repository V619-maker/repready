/**
 * MongoDB-backed sliding-window rate limiter for Vercel serverless.
 *
 * Uses a `rateLimits` collection with a TTL index on `expiresAt`.
 * Each document = one request hit, keyed by (bucket + identifier).
 * To check: count recent docs in the window. If over limit → 429.
 *
 * Usage:
 *   const result = await checkRateLimit(db, {
 *     key: userId || ip,          // who
 *     endpoint: '/api/evaluate',  // what
 *     limit: 20,                  // max requests
 *     windowSeconds: 60,          // per this many seconds
 *   })
 *   if (!result.allowed) return NextResponse.json(
 *     { error: 'Too many requests' }, { status: 429 }
 *   )
 */

const COLLECTION = 'rateLimits'

/** Ensure TTL index exists. Called once per cold start. */
let indexEnsured = false
async function ensureIndex(db) {
  if (indexEnsured) return
  try {
    await db.collection(COLLECTION).createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0 }   // MongoDB removes docs when expiresAt passes
    )
    indexEnsured = true
  } catch {
    // Index already exists — fine
    indexEnsured = true
  }
}

/**
 * @param {import('mongodb').Db} db
 * @param {object} opts
 * @param {string} opts.key        - Unique caller identifier (userId or IP)
 * @param {string} opts.endpoint   - Endpoint name for separate buckets
 * @param {number} opts.limit      - Max requests allowed in the window
 * @param {number} opts.windowSeconds - Window size in seconds (default 60)
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfterSeconds?: number}>}
 */
export async function checkRateLimit(db, { key, endpoint, limit, windowSeconds = 60 }) {
  await ensureIndex(db)

  const col = db.collection(COLLECTION)
  const bucket = `${endpoint}:${key}`
  const now = new Date()
  const windowStart = new Date(now.getTime() - windowSeconds * 1000)
  const expiresAt = new Date(now.getTime() + windowSeconds * 1000)

  // Count hits in the current window
  const count = await col.countDocuments({
    bucket,
    createdAt: { $gte: windowStart },
  })

  if (count >= limit) {
    // Find the oldest hit in the window to calculate retry-after
    const oldest = await col.findOne(
      { bucket, createdAt: { $gte: windowStart } },
      { sort: { createdAt: 1 }, projection: { createdAt: 1 } }
    )
    const retryAfterSeconds = oldest
      ? Math.ceil((oldest.createdAt.getTime() + windowSeconds * 1000 - now.getTime()) / 1000)
      : windowSeconds

    return { allowed: false, remaining: 0, retryAfterSeconds }
  }

  // Record this hit
  await col.insertOne({ bucket, createdAt: now, expiresAt })

  return { allowed: true, remaining: limit - count - 1 }
}

/** Default limits by endpoint category */
export const RATE_LIMITS = {
  // Global: safety net across ALL endpoints, per-user (authed) or per-IP (unauthed)
  global:         { limit: 120, windowSeconds: 60 },
  // Global for unauthenticated callers: tighter
  globalUnauthed: { limit: 30, windowSeconds: 60 },
  // Scoring: expensive (Gemini API call), limit tightly
  evaluate:       { limit: 10, windowSeconds: 60 },
  // File uploads: moderate
  upload:         { limit: 10, windowSeconds: 60 },
  // Product doc creation (paste): moderate
  productDoc:     { limit: 20, windowSeconds: 60 },
  // General API reads: generous
  read:           { limit: 60, windowSeconds: 60 },
  // Auth-related: tight to prevent brute force
  auth:           { limit: 10, windowSeconds: 60 },
  // Coach: Gemini call (boardroom fallback), same as evaluate
  coach:          { limit: 10, windowSeconds: 60 },
  // Boardroom: expensive Gemini scoring call
  boardroom:      { limit: 10, windowSeconds: 60 },
  // Admin writes: manager-only settings changes, moderate
  adminWrite:     { limit: 20, windowSeconds: 60 },
  // Admin reads: manager-only data fetches, generous
  adminRead:      { limit: 30, windowSeconds: 60 },
  // Credit deduction: billing endpoint, tight to prevent abuse
  deductCredit:   { limit: 5, windowSeconds: 60 },
}
