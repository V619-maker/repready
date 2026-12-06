/**
 * Tests for lib/api-error.mjs — centralized API error handling.
 */

import { describe, it, expect, vi } from 'vitest'
import {
  ApiError,
  ErrorCode,
  errorResponse,
  handleApiError,
} from './api-error.mjs'

// ── ApiError class ───────────────────────────────────────────────────────

describe('ApiError', () => {
  it('creates an error with all fields', () => {
    const err = new ApiError('Not found', 404, ErrorCode.NOT_FOUND, { id: '123' })
    expect(err.message).toBe('Not found')
    expect(err.status).toBe(404)
    expect(err.code).toBe('NOT_FOUND')
    expect(err.details).toEqual({ id: '123' })
    expect(err.name).toBe('ApiError')
    expect(err).toBeInstanceOf(Error)
  })

  it('defaults to 500 and INTERNAL_ERROR', () => {
    const err = new ApiError('Something broke')
    expect(err.status).toBe(500)
    expect(err.code).toBe('INTERNAL_ERROR')
    expect(err.details).toBeUndefined()
  })
})

// ── errorResponse ────────────────────────────────────────────────────────

describe('errorResponse()', () => {
  it('returns a NextResponse with correct status and body', async () => {
    const res = errorResponse('Bad request', 400, ErrorCode.VALIDATION_FAILED)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body).toEqual({
      error: {
        message: 'Bad request',
        code: 'VALIDATION_FAILED',
      },
    })
  })

  it('includes details when provided', async () => {
    const details = [{ path: 'email', message: 'Invalid email' }]
    const res = errorResponse('Validation error', 400, ErrorCode.VALIDATION_FAILED, details)
    const body = await res.json()
    expect(body.error.details).toEqual(details)
  })

  it('omits details when undefined', async () => {
    const res = errorResponse('Error', 500)
    const body = await res.json()
    expect(body.error).not.toHaveProperty('details')
  })
})

// ── handleApiError ───────────────────────────────────────────────────────

describe('handleApiError()', () => {
  it('handles ApiError instances', async () => {
    const err = new ApiError('Org not found', 404, ErrorCode.NOT_FOUND)
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(body.error.code).toBe('NOT_FOUND')
    expect(body.error.message).toBe('Org not found')
  })

  it('handles MongoDB duplicate key (11000)', async () => {
    const err = new Error('E11000 duplicate key')
    err.name = 'MongoServerError'
    err.code = 11000
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error.code).toBe('CONFLICT')
  })

  it('handles MongoNetworkError', async () => {
    const err = new Error('connection refused')
    err.name = 'MongoNetworkError'
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.error.code).toBe('DB_ERROR')
  })

  it('handles MongoServerSelectionError', async () => {
    const err = new Error('no servers')
    err.name = 'MongoServerSelectionError'
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.error.code).toBe('DB_ERROR')
  })

  it('handles MongoDB timeout (code 50)', async () => {
    const err = new Error('operation exceeded time limit')
    err.name = 'MongoServerError'
    err.code = 50
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(504)
    const body = await res.json()
    expect(body.error.code).toBe('TIMEOUT')
  })

  it('handles generic MongoDB errors', async () => {
    const err = new Error('some mongo error')
    err.name = 'MongoWriteConcernError'
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.error.code).toBe('DB_ERROR')
  })

  it('handles fetch errors (external service)', async () => {
    const err = new TypeError('fetch failed')
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.error.code).toBe('EXTERNAL_SERVICE_ERROR')
  })

  it('handles unknown errors as 500', async () => {
    const err = new Error('something unexpected')
    const res = handleApiError(err, 'test')
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.error.code).toBe('INTERNAL_ERROR')
  })

  it('hides error message in production', async () => {
    const origEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const err = new Error('sensitive details here')
      const res = handleApiError(err, 'test')
      const body = await res.json()
      expect(body.error.message).toBe('Internal server error')
    } finally {
      process.env.NODE_ENV = origEnv
    }
  })
})

// ── ErrorCode enum ───────────────────────────────────────────────────────

describe('ErrorCode', () => {
  it('has all expected codes', () => {
    expect(ErrorCode.VALIDATION_FAILED).toBe('VALIDATION_FAILED')
    expect(ErrorCode.UNAUTHORIZED).toBe('UNAUTHORIZED')
    expect(ErrorCode.FORBIDDEN).toBe('FORBIDDEN')
    expect(ErrorCode.NOT_FOUND).toBe('NOT_FOUND')
    expect(ErrorCode.CONFLICT).toBe('CONFLICT')
    expect(ErrorCode.RATE_LIMITED).toBe('RATE_LIMITED')
    expect(ErrorCode.DB_ERROR).toBe('DB_ERROR')
    expect(ErrorCode.TIMEOUT).toBe('TIMEOUT')
    expect(ErrorCode.EXTERNAL_SERVICE_ERROR).toBe('EXTERNAL_SERVICE_ERROR')
  })
})
