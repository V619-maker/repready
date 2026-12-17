/**
 * Structured JSON logger for RepReady serverless functions.
 *
 * Outputs one JSON line per log event, compatible with Vercel's log drain,
 * Datadog, and any JSON-line ingestion service.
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
 * Serialize an error into a loggable object (no circular refs).
 */
function serializeError(err) {
  if (!err) return undefined
  if (typeof err === 'string') return { message: err }
  return {
    name: err.name,
    message: err.message,
    code: err.code,
    status: err.status,
    stack: process.env.NODE_ENV === 'production'
      ? err.stack?.split('\n').slice(0, 3).join(' | ')  // truncate in prod
      : err.stack,
  }
}

/**
 * Build and emit a structured log line.
 */
function emit(level, message, context = {}) {
  if (LOG_LEVELS[level] < MIN_LEVEL) return

  const { error, ...rest } = context
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    service: 'repready',
    ...rest,
  }

  // Attach serialized error if present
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
