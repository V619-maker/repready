/**
 * Centralized API error handling for RepReady.
 *
 * Provides:
 *  1. ApiError class — typed errors with HTTP status codes
 *  2. errorResponse() — consistent JSON error shape
 *  3. handleApiError() — catch-all that maps known error types to proper responses
 *
 * Usage:
 *   import { ApiError, handleApiError } from '@/lib/api-error.mjs'
 *
 *   // Throw a typed error in business logic
 *   throw new ApiError('Org not found', 404, 'ORG_NOT_FOUND')
 *
 *   // Catch-all in route handler
 *   try { ... } catch (err) { return handleApiError(err, 'sessions.POST') }
 */

import { NextResponse } from 'next/server'

// ── Error codes ──────────────────────────────────────────────────────────
// Enum of machine-readable error codes for clients to switch on.
export const ErrorCode = {
  // 400 family
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  MISSING_PARAM: 'MISSING_PARAM',
  INVALID_BODY: 'INVALID_BODY',

  // 401 / 403
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',

  // 404
  NOT_FOUND: 'NOT_FOUND',

  // 409
  CONFLICT: 'CONFLICT',

  // 429
  RATE_LIMITED: 'RATE_LIMITED',

  // 500 family
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  DB_ERROR: 'DB_ERROR',
  EXTERNAL_SERVICE_ERROR: 'EXTERNAL_SERVICE_ERROR',
  TIMEOUT: 'TIMEOUT',
}

// ── ApiError class ───────────────────────────────────────────────────────
/**
 * Custom error class for API errors with status code and error code.
 *
 * @example
 *   throw new ApiError('Session not found', 404, 'NOT_FOUND')
 *   throw new ApiError('Rate limit exceeded', 429, 'RATE_LIMITED')
 */
export class ApiError extends Error {
  /**
   * @param {string} message - Human-readable error message
   * @param {number} [status=500] - HTTP status code
   * @param {string} [code='INTERNAL_ERROR'] - Machine-readable error code
   * @param {Object} [details] - Optional extra detail (validation issues, etc.)
   */
  constructor(message, status = 500, code = ErrorCode.INTERNAL_ERROR, details = undefined) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

// ── errorResponse ────────────────────────────────────────────────────────
/**
 * Build a consistent JSON error response.
 *
 * Shape:
 *   {
 *     error: { message, code, details? }
 *   }
 *
 * @param {string} message - Human-readable message
 * @param {number} status - HTTP status code
 * @param {string} code - Error code from ErrorCode enum
 * @param {any} [details] - Optional extra info (Zod issues, etc.)
 * @returns {NextResponse}
 */
export function errorResponse(message, status, code = ErrorCode.INTERNAL_ERROR, details = undefined) {
  const body = {
    error: {
      message,
      code,
      ...(details !== undefined && { details }),
    },
  }
  return NextResponse.json(body, { status })
}

// ── handleApiError ───────────────────────────────────────────────────────
/**
 * Catch-all error handler that maps various error types to proper HTTP responses.
 *
 * Handles:
 *  - ApiError → uses its status and code
 *  - MongoDB errors → 500 with DB_ERROR code
 *  - MongoServerError 11000 (duplicate key) → 409 CONFLICT
 *  - Timeout errors → 504 TIMEOUT
 *  - Everything else → 500 INTERNAL_ERROR
 *
 * @param {Error} err - The caught error
 * @param {string} [label='unknown'] - Route label for logging (e.g. 'sessions.POST')
 * @returns {NextResponse}
 */
export function handleApiError(err, label = 'unknown') {
  // Log every error for debugging
  console.error(`[api] Error in ${label}:`, err.message)

  // ── Custom ApiError ────────────────────────────────────────────────
  if (err instanceof ApiError) {
    return errorResponse(err.message, err.status, err.code, err.details)
  }

  // ── MongoDB duplicate key ──────────────────────────────────────────
  if (err.name === 'MongoServerError' && err.code === 11000) {
    return errorResponse(
      'A record with that key already exists',
      409,
      ErrorCode.CONFLICT
    )
  }

  // ── MongoDB network / timeout ──────────────────────────────────────
  if (
    err.name === 'MongoNetworkError' ||
    err.name === 'MongoServerSelectionError'
  ) {
    return errorResponse(
      'Database temporarily unavailable',
      503,
      ErrorCode.DB_ERROR
    )
  }

  // MongoDB operation timeout (maxTimeMS exceeded)
  if (err.name === 'MongoServerError' && err.code === 50) {
    return errorResponse(
      'Database query timed out',
      504,
      ErrorCode.TIMEOUT
    )
  }

  // ── Generic MongoDB errors ─────────────────────────────────────────
  if (err.name?.startsWith('Mongo')) {
    return errorResponse(
      'Database error',
      500,
      ErrorCode.DB_ERROR
    )
  }

  // ── Fetch / external service errors ────────────────────────────────
  if (err.name === 'TypeError' && err.message?.includes('fetch')) {
    return errorResponse(
      'External service unavailable',
      502,
      ErrorCode.EXTERNAL_SERVICE_ERROR
    )
  }

  // ── Default: 500 ──────────────────────────────────────────────────
  return errorResponse(
    process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    500,
    ErrorCode.INTERNAL_ERROR
  )
}
