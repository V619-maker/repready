/**
 * Structured JSON logger for RepReady serverless functions.
 *
 * Outputs one JSON line per log event, compatible with Vercel's log drain,
 * Datadog, and any JSON-line ingestion service.
 *
 * Includes a depth-capped, circular-safe redactor that strips sensitive
 * keys (tokens, secrets, credentials, raw transcripts) from every log
 * entry — so callers don't need to remember to sanitize.
 *
 * Usage:
 *   import { logger } from '@/lib/logger.mjs'
 *   logger.info('Session created', { sessionId, userId })
 *   logger.error('Scoring failed', { error: err, route: '/boardroom' })
 *   logger.warn('Rate limit near threshold', { remaining: 2 })
 */

const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }

// In production, skip debug logs to reduce noise
const MIN_LEVEL = process.env.NODE_ENV === 'production' ? LOG_LEVELS.info : LOG_LEVELS.debug

/**
 * Keys whose values must never appear in logs.
 * Matched case-insensitively against object keys at any depth.
 */
const SENSITIVE_KEY_PATTERNS = [
  'token',
  'secret',
  'password',
  'passwd',
  'authorization',
  'cookie',
  'apikey',
  'api_key',
  'mongourl',
  'mongo_url',
  'mongodb_uri',
  'database_url',
  'connectionstring',
  'connection_string',
  'transcript',
  'dealcontext',
  'deal_context',
  'dek',                 // data encryption key
  'encryptionkey',
  'encryption_key',
  'masterkey',
  'master_key',
  'privatekey',
  'private_key',
  'clerk_secret',
  'signing_secret',
  'webhook_secret',
]

// Pre-build a Set of lowercase patterns for O(1) lookup
const SENSITIVE_KEYS = new Set(SENSITIVE_KEY_PATTERNS)

const REDACTED = '[REDACTED]'
const MAX_DEPTH = 8  // prevent runaway recursion on deep/circular objects

/**
 * Check whether a key (case-insensitive) matches any sensitive pattern.
 * Uses exact match first, then substring check for compound keys like
 * "x-clerk-secret-key" or "google_api_key".
 */
function isSensitiveKey(key) {
  const lower = key.toLowerCase().replace(/-/g, '')  // normalize hyphens
  if (SENSITIVE_KEYS.has(lower)) return true
  // Substring check: does any pattern appear inside the key?
  for (const pattern of SENSITIVE_KEY_PATTERNS) {
    if (lower.includes(pattern)) return true
  }
  return false
}

/**
 * Recursively redact sensitive keys from an object.
 * Handles circular references and caps depth to prevent stack overflow.
 *
 * @param {*} obj - Value to redact
 * @param {number} depth - Current recursion depth
 * @param {WeakSet} seen - Tracks visited objects to prevent circular refs
 * @returns {*} Redacted copy (original is never mutated)
 */
export function redact(obj, depth = 0, seen = new WeakSet()) {
  // Primitives pass through unchanged
  if (obj === null || obj === undefined) return obj
  if (typeof obj !== 'object') return obj

  // Circular reference guard
  if (seen.has(obj)) return '[Circular]'
  seen.add(obj)

  // Depth guard
  if (depth >= MAX_DEPTH) return '[MaxDepth]'

  // Arrays: redact each element
  if (Array.isArray(obj)) {
    return obj.map(item => redact(item, depth + 1, seen))
  }

  // Plain objects: redact sensitive keys, recurse into the rest
  const result = {}
  for (const [key, value] of Object.entries(obj)) {
    if (isSensitiveKey(key)) {
      result[key] = REDACTED
    } else {
      result[key] = redact(value, depth + 1, seen)
    }
  }
  return result
}

/**
 * Serialize an error into a loggable object (no circular refs).
 * Sensitive fields embedded in errors (e.g. err.config.headers.Authorization
 * from Axios/SDK errors) are automatically redacted.
 */
function serializeError(err) {
  if (!err) return undefined
  if (typeof err === 'string') return { message: err }

  const serialized = {
    name: err.name,
    message: err.message,
    code: err.code,
    status: err.status,
    stack: process.env.NODE_ENV === 'production'
      ? err.stack?.split('\n').slice(0, 3).join(' | ')  // truncate in prod
      : err.stack,
  }

  // If the error has extra properties (e.g. Axios config, response data),
  // capture them but run through the redactor
  if (err.config) {
    serialized.config = redact(err.config)
  }
  if (err.response?.data) {
    serialized.responseData = redact(err.response.data)
  }

  return serialized
}

/**
 * Build and emit a structured log line.
 * All context fields are redacted before serialization.
 */
function emit(level, message, context = {}) {
  if (LOG_LEVELS[level] < MIN_LEVEL) return

  const { error, ...rest } = context

  // Redact the context — catches any sensitive values callers pass
  const safeContext = redact(rest)

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    service: 'repready',
    ...safeContext,
  }

  // Attach serialized + redacted error if present
  if (error) {
    entry.error = serializeError(error)
  }

  // Vercel streams stdout/stderr as separate log levels in its dashboard.
  // error/warn → stderr, info/debug → stdout
  const stream = level === 'error' || level === 'warn' ? 'error' : 'log'
  console[stream](JSON.stringify(entry))
}

export const logger = {
  debug: (msg, ctx) => emit('debug', msg, ctx),
  info:  (msg, ctx) => emit('info', msg, ctx),
  warn:  (msg, ctx) => emit('warn', msg, ctx),
  error: (msg, ctx) => emit('error', msg, ctx),
}
