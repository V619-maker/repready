/**
 * Tests for lib/sanitize.mjs — NoSQL injection prevention, query timeouts,
 * and Zod API input validation.
 */

import { describe, it, expect } from 'vitest'
import {
  sanitize,
  sanitizeObject,
  withTimeout,
  DEFAULT_QUERY_TIMEOUT_MS,
  HEAVY_QUERY_TIMEOUT_MS,
  apiSchemas,
  validateBody,
} from './sanitize.mjs'

// ── sanitize() ────────────────────────────────────────────────────────────

describe('sanitize()', () => {
  it('passes through safe strings', () => {
    expect(sanitize('hello@example.com')).toBe('hello@example.com')
  })

  it('passes through numbers', () => {
    expect(sanitize(42)).toBe(42)
  })

  it('passes through null/undefined', () => {
    expect(sanitize(null)).toBeNull()
    expect(sanitize(undefined)).toBeUndefined()
  })

  it('strips $ operators from objects', () => {
    const malicious = { email: 'test@test.com', role: { $gt: '' } }
    const result = sanitize(malicious)
    expect(result.email).toBe('test@test.com')
    expect(result.role).toEqual({})
  })

  it('strips $ne operator', () => {
    const malicious = { password: { $ne: '' } }
    const result = sanitize(malicious)
    expect(result.password).toEqual({})
  })

  it('strips nested $ operators', () => {
    const malicious = { $where: 'this.isAdmin' }
    const result = sanitize(malicious)
    expect(result).toEqual({})
  })
})

// ── sanitizeObject() ──────────────────────────────────────────────────────

describe('sanitizeObject()', () => {
  it('sanitizes all values in a plain object', () => {
    const input = {
      name: 'Test',
      query: { $gt: '' },
      list: [1, 2, { $ne: null }],
    }
    const result = sanitizeObject(input)
    expect(result.name).toBe('Test')
    expect(result.query).toEqual({})
  })

  it('strips top-level $ keys', () => {
    const input = { $where: '1==1', name: 'safe' }
    const result = sanitizeObject(input)
    expect(result).toEqual({ name: 'safe' })
    expect(result.$where).toBeUndefined()
  })

  it('handles arrays', () => {
    const result = sanitizeObject([{ $gt: '' }, 'safe'])
    expect(result).toEqual([{}, 'safe'])
  })

  it('returns null/undefined as-is', () => {
    expect(sanitizeObject(null)).toBeNull()
    expect(sanitizeObject(undefined)).toBeUndefined()
  })
})

// ── withTimeout() ─────────────────────────────────────────────────────────

describe('withTimeout()', () => {
  it('adds default maxTimeMS', () => {
    const opts = withTimeout()
    expect(opts.maxTimeMS).toBe(DEFAULT_QUERY_TIMEOUT_MS)
  })

  it('preserves existing options', () => {
    const opts = withTimeout({ projection: { _id: 0 } })
    expect(opts.projection).toEqual({ _id: 0 })
    expect(opts.maxTimeMS).toBe(DEFAULT_QUERY_TIMEOUT_MS)
  })

  it('allows custom timeout', () => {
    const opts = withTimeout({}, HEAVY_QUERY_TIMEOUT_MS)
    expect(opts.maxTimeMS).toBe(HEAVY_QUERY_TIMEOUT_MS)
  })

  it('does not override caller-provided maxTimeMS', () => {
    const opts = withTimeout({ maxTimeMS: 1000 })
    expect(opts.maxTimeMS).toBe(1000)
  })
})

// ── apiSchemas ────────────────────────────────────────────────────────────

describe('apiSchemas', () => {
  it('validates a valid session body', () => {
    const body = {
      orgId: 'org_123',
      userEmail: 'rep@example.com',
      persona: 'richard',
      transcript: 'Hello, how can I help?',
    }
    const result = apiSchemas.sessions.safeParse(body)
    expect(result.success).toBe(true)
  })

  it('rejects session with invalid email', () => {
    const body = {
      orgId: 'org_123',
      userEmail: 'not-an-email',
      persona: 'richard',
      transcript: 'Hello',
    }
    const result = apiSchemas.sessions.safeParse(body)
    expect(result.success).toBe(false)
  })

  it('rejects session with missing orgId', () => {
    const body = {
      userEmail: 'rep@example.com',
      persona: 'richard',
      transcript: 'Hello',
    }
    const result = apiSchemas.sessions.safeParse(body)
    expect(result.success).toBe(false)
  })

  it('validates a valid webhook body', () => {
    const body = {
      url: 'https://hooks.slack.com/test',
      events: ['session.completed'],
    }
    const result = apiSchemas.webhooks.safeParse(body)
    expect(result.success).toBe(true)
  })

  it('rejects webhook with non-URL', () => {
    const body = {
      url: 'not-a-url',
      events: ['session.completed'],
    }
    const result = apiSchemas.webhooks.safeParse(body)
    expect(result.success).toBe(false)
  })

  it('allows passthrough of extra fields', () => {
    const body = {
      orgId: 'org_123',
      userEmail: 'rep@example.com',
      persona: 'richard',
      transcript: 'Hello',
      extraField: 'should pass through',
    }
    const result = apiSchemas.sessions.safeParse(body)
    expect(result.success).toBe(true)
    expect(result.data.extraField).toBe('should pass through')
  })
})

// ── validateBody() ────────────────────────────────────────────────────────

describe('validateBody()', () => {
  it('sanitizes and validates in one step', () => {
    const body = {
      orgId: 'org_123',
      userEmail: 'rep@example.com',
      persona: 'richard',
      transcript: 'Hello',
      malicious: { $gt: '' },
    }
    const result = validateBody(body, apiSchemas.sessions)
    expect(result.success).toBe(true)
    // $ operator should be stripped
    expect(result.data.malicious).toEqual({})
  })

  it('returns error object on validation failure', () => {
    const body = { orgId: '', userEmail: 'bad' }
    const result = validateBody(body, apiSchemas.sessions)
    expect(result.success).toBe(false)
    expect(result.error.issues.length).toBeGreaterThan(0)
  })
})
