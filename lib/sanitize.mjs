/**
 * Input sanitization & query safety utilities for RepReady.
 *
 * Three layers of protection:
 *  1. sanitize()   — strips MongoDB operators ($gt, $ne, etc.) from user input
 *  2. withTimeout()— wraps a MongoDB cursor/query options with maxTimeMS
 *  3. Zod schemas  — validate API request bodies before they reach business logic
 *
 * Usage:
 *   import { sanitize, sanitizeObject, withTimeout, apiSchemas } from '@/lib/sanitize.mjs'
 */

import mongoSanitize from 'mongo-sanitize'
import { z } from 'zod'

// ── 1. NoSQL Injection Prevention ─────────────────────────────────────────

/**
 * Strip any keys starting with `$` from a value.
 * Works on strings, numbers, objects, and arrays.
 * Returns a clean copy — never mutates the original.
 *
 * @param {any} input - User-provided value (query param, body field, etc.)
 * @returns {any} - Cleaned value safe for MongoDB queries
 *
 * Example:
 *   sanitize({ email: 'a@b.com', role: { $gt: '' } })
 *   // → { email: 'a@b.com', role: {} }
 */
export function sanitize(input) {
  if (input === null || input === undefined) return input
  return mongoSanitize(input)
}

/**
 * Sanitize every value in a plain object (one level deep).
 * Useful for cleaning an entire request body or query params object.
 *
 * @param {Object} obj - Object whose values should be sanitized
 * @returns {Object} - New object with sanitized values
 */
export function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object') return obj
  if (Array.isArray(obj)) return obj.map(sanitize)

  const cleaned = {}
  for (const [key, value] of Object.entries(obj)) {
    // Strip keys that start with $ at the top level too
    if (key.startsWith('$')) continue
    cleaned[key] = sanitize(value)
  }
  return cleaned
}

// ── 2. Query Timeout Protection ───────────────────────────────────────────

/**
 * Default query timeout in milliseconds.
 * On Atlas M0, a runaway query can freeze the shared cluster.
 * 5 seconds is generous for indexed lookups; bump for aggregations.
 */
export const DEFAULT_QUERY_TIMEOUT_MS = 5_000

/**
 * Heavy query timeout for aggregation pipelines, batch operations, etc.
 */
export const HEAVY_QUERY_TIMEOUT_MS = 15_000

/**
 * Merge maxTimeMS into find/aggregate options.
 * If the caller already set maxTimeMS, their value wins.
 *
 * @param {Object} [options={}] - MongoDB query options
 * @param {number} [timeoutMs] - Override timeout (default: DEFAULT_QUERY_TIMEOUT_MS)
 * @returns {Object} - Options with maxTimeMS set
 *
 * Usage:
 *   db.collection('sessions').find(query, withTimeout())
 *   db.collection('sessions').find(query, withTimeout({ projection: { _id: 0 } }))
 *   db.collection('sessions').aggregate(pipeline, withTimeout({}, HEAVY_QUERY_TIMEOUT_MS))
 */
export function withTimeout(options = {}, timeoutMs = DEFAULT_QUERY_TIMEOUT_MS) {
  if (options.maxTimeMS) return options  // caller override
  return { ...options, maxTimeMS: timeoutMs }
}

// ── 3. Zod API Input Validation Schemas ───────────────────────────────────

// Common reusable pieces
const orgIdField = z.string().min(1).max(200)
const emailField = z.string().email().max(320)
const uuidField = z.string().uuid()
const urlField = z.string().url().max(2048)
const safeString = z.string().max(10_000)  // General text field cap
const shortString = z.string().max(500)    // Names, titles, slugs

/**
 * API input validation schemas keyed by endpoint slug.
 * Each schema validates the POST/PUT body for that endpoint.
 *
 * Usage:
 *   const result = apiSchemas.sessions.safeParse(body)
 *   if (!result.success) return NextResponse.json({ error: result.error.issues }, { status: 400 })
 *   const cleanBody = result.data
 */
export const apiSchemas = {
  // POST /api/sessions — save a practice session
  sessions: z.object({
    sessionId: uuidField.optional(),
    orgId: orgIdField,
    userEmail: emailField,
    persona: shortString,
    transcript: safeString,
    duration: z.number().int().min(0).max(7200).optional(),  // max 2 hours
    score: z.number().min(0).max(100).optional(),
    criteria: z.array(z.object({
      key: shortString,
      name: shortString,
      score: z.number().min(0).max(100),
      feedback: safeString.optional(),
    })).optional(),
    metadata: z.record(z.unknown()).optional(),
  }).passthrough(),  // allow extra fields we don't validate yet

  // POST /api/boardroom — evaluate a transcript
  boardroom: z.object({
    orgId: orgIdField,
    userEmail: emailField,
    persona: shortString,
    transcript: safeString,
  }).passthrough(),

  // POST /api/product-docs — create a product doc
  productDocs: z.object({
    workspaceId: shortString,
    name: shortString.min(1),
    content: safeString,
    type: z.enum(['document', 'faq', 'objection_handler', 'playbook']).optional(),
  }).passthrough(),

  // POST /api/scenarios — create a scenario
  scenarios: z.object({
    workspaceId: shortString,
    name: shortString.min(1),
    description: safeString.optional(),
    persona: shortString.optional(),
    difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  }).passthrough(),

  // POST /api/assignments — create an assignment
  assignments: z.object({
    orgId: orgIdField,
    title: shortString.min(1),
    reps: z.array(emailField).min(1).max(100),
    scenarioId: shortString.optional(),
    dueDate: z.string().optional(),
  }).passthrough(),

  // POST /api/workspace-settings — update workspace settings
  workspaceSettings: z.object({
    workspaceId: shortString,
  }).passthrough(),

  // POST /api/org-criteria — update org scoring criteria
  orgCriteria: z.object({
    orgId: orgIdField,
    criteria: z.array(z.object({
      key: shortString,
      name: shortString,
      description: safeString.optional(),
      weight: z.number().min(0).max(100).optional(),
    })).min(1).max(20),
  }).passthrough(),

  // POST /api/webhooks — register a webhook
  webhooks: z.object({
    url: urlField,
    events: z.array(shortString).min(1).max(50),
    secret: shortString.optional(),
  }).passthrough(),

  // POST /api/gong/connect — connect Gong integration
  gongConnect: z.object({
    accessKey: shortString,
    accessKeySecret: shortString,
    baseUrl: urlField.optional(),
  }).passthrough(),

  // POST /api/crm/connect — connect CRM
  crmConnect: z.object({
    provider: z.enum(['salesforce', 'hubspot', 'zoho']),
  }).passthrough(),
}

/**
 * Validate a request body against a schema.
 * Returns { success: true, data } or { success: false, error: NextResponse }.
 *
 * Usage:
 *   const v = validateBody(body, apiSchemas.sessions)
 *   if (!v.success) return v.error
 *   const cleanBody = v.data
 */
export function validateBody(body, schema) {
  // First sanitize to strip $ operators
  const sanitized = sanitizeObject(body)

  // Then validate with Zod
  const result = schema.safeParse(sanitized)
  if (!result.success) {
    const issues = result.error.issues.map(i => ({
      path: i.path.join('.'),
      message: i.message,
    }))
    return {
      success: false,
      error: { issues, message: 'Validation failed' },
    }
  }

  return { success: true, data: result.data }
}
