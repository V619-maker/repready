/**
 * Tests for lib/logger.mjs — structured JSON logger with sensitive-field redaction.
 *
 * Tests:
 * - redact() strips sensitive keys at any depth
 * - redact() handles circular references, max depth, arrays, primitives
 * - isSensitiveKey matches exact, substring, and hyphenated keys
 * - serializeError redacts err.config and err.response embedded credentials
 * - emit() redacts context before logging
 * - Stream routing (error/warn → stderr, info/debug → stdout)
 * - JSON output structure
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { logger, redact } from './logger.mjs'

describe('logger', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ==========================================
  // redact() unit tests
  // ==========================================
  describe('redact()', () => {
    it('passes primitives through unchanged', () => {
      expect(redact(null)).toBeNull()
      expect(redact(undefined)).toBeUndefined()
      expect(redact(42)).toBe(42)
      expect(redact('hello')).toBe('hello')
      expect(redact(true)).toBe(true)
    })

    it('redacts exact sensitive key matches (case-insensitive)', () => {
      const input = {
        userId: 'u123',
        token: 'secret-jwt-value',
        Password: 'hunter2',
        AUTHORIZATION: 'Bearer xyz',
      }
      const result = redact(input)
      expect(result.userId).toBe('u123')
      expect(result.token).toBe('[REDACTED]')
      expect(result.Password).toBe('[REDACTED]')
      expect(result.AUTHORIZATION).toBe('[REDACTED]')
    })

    it('redacts keys containing sensitive substrings', () => {
      const input = {
        'x-api-token': 'abc',
        clerkSecretKey: 'sk_test_xxx',
        GOOGLE_API_KEY: 'AIza...',
        mongoUrl: 'mongodb+srv://...',
        myPasswordHash: 'hashed',
      }
      const result = redact(input)
      expect(result['x-api-token']).toBe('[REDACTED]')
      expect(result.clerkSecretKey).toBe('[REDACTED]')
      expect(result.GOOGLE_API_KEY).toBe('[REDACTED]')
      expect(result.mongoUrl).toBe('[REDACTED]')
      expect(result.myPasswordHash).toBe('[REDACTED]')
    })

    it('redacts nested objects recursively', () => {
      const input = {
        config: {
          headers: {
            Authorization: 'Bearer secret',
            'Content-Type': 'application/json',
          },
          data: { transcript: 'raw customer conversation' },
        },
        route: '/api/test',
      }
      const result = redact(input)
      expect(result.config.headers.Authorization).toBe('[REDACTED]')
      expect(result.config.headers['Content-Type']).toBe('application/json')
      expect(result.config.data.transcript).toBe('[REDACTED]')
      expect(result.route).toBe('/api/test')
    })

    it('handles arrays — redacts sensitive keys inside array elements', () => {
      const input = [
        { name: 'safe', token: 'leaked' },
        { name: 'also-safe', password: 'leaked2' },
      ]
      const result = redact(input)
      expect(result[0].name).toBe('safe')
      expect(result[0].token).toBe('[REDACTED]')
      expect(result[1].password).toBe('[REDACTED]')
    })

    it('handles circular references without throwing', () => {
      const obj = { a: 1 }
      obj.self = obj
      const result = redact(obj)
      expect(result.a).toBe(1)
      expect(result.self).toBe('[Circular]')
    })

    it('caps recursion at MAX_DEPTH', () => {
      // Build a deeply nested object (10 levels deep)
      let deep = { value: 'bottom' }
      for (let i = 0; i < 10; i++) {
        deep = { nested: deep }
      }
      const result = redact(deep)
      // Should have [MaxDepth] somewhere in the chain rather than throwing
      const json = JSON.stringify(result)
      expect(json).toContain('[MaxDepth]')
    })

    it('does not mutate the original object', () => {
      const original = { token: 'secret', safe: 'value' }
      const result = redact(original)
      expect(original.token).toBe('secret')    // original untouched
      expect(result.token).toBe('[REDACTED]')   // copy redacted
    })

    it('redacts RepReady-specific sensitive keys', () => {
      const input = {
        dek: 'data-encryption-key-bytes',
        dealContext: '{ "revenue": 50000, "contacts": [...] }',
        deal_context: 'raw deal data',
        encryption_key: 'master-key-hex',
        webhook_secret: 'whsec_xxx',
        database_url: 'postgres://...',
        connectionString: 'mongodb+srv://user:pass@host/db',
      }
      const result = redact(input)
      for (const key of Object.keys(input)) {
        expect(result[key]).toBe('[REDACTED]')
      }
    })
  })

  // ==========================================
  // serializeError + redaction tests
  // ==========================================
  describe('serializeError with redaction', () => {
    it('redacts Axios-style err.config.headers', () => {
      const err = new Error('Request failed')
      err.config = {
        url: 'https://api.example.com/data',
        headers: {
          Authorization: 'Bearer sk-live-xxx',
          'Content-Type': 'application/json',
        },
      }
      logger.error('API call failed', { error: err })

      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.error.config.url).toBe('https://api.example.com/data')
      expect(output.error.config.headers.Authorization).toBe('[REDACTED]')
      expect(output.error.config.headers['Content-Type']).toBe('application/json')
    })

    it('redacts err.response.data with tokens', () => {
      const err = new Error('401 Unauthorized')
      err.response = {
        status: 401,
        data: {
          error: 'invalid_token',
          token: 'leaked-refresh-token',
        },
      }
      logger.error('Auth failed', { error: err })

      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.error.responseData.error).toBe('invalid_token')
      expect(output.error.responseData.token).toBe('[REDACTED]')
    })
  })

  // ==========================================
  // Context redaction in emit()
  // ==========================================
  describe('context redaction', () => {
    it('redacts sensitive keys passed in context', () => {
      logger.info('User action', {
        userId: 'u123',
        token: 'jwt-value',
        apiKey: 'key-abc',
        route: '/api/sessions',
      })

      const output = JSON.parse(console.log.mock.calls[0][0])
      expect(output.userId).toBe('u123')
      expect(output.token).toBe('[REDACTED]')
      expect(output.apiKey).toBe('[REDACTED]')
      expect(output.route).toBe('/api/sessions')
    })

    it('redacts deeply nested context values', () => {
      logger.warn('Suspicious request', {
        request: {
          headers: { cookie: 'session=abc123' },
          body: { password: 'hunter2', username: 'admin' },
        },
      })

      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.request.headers.cookie).toBe('[REDACTED]')
      expect(output.request.body.password).toBe('[REDACTED]')
      expect(output.request.body.username).toBe('admin')
    })
  })

  // ==========================================
  // Existing behavior preserved
  // ==========================================
  describe('info()', () => {
    it('emits a JSON line to stdout', () => {
      logger.info('test message', { userId: 'u123' })

      expect(console.log).toHaveBeenCalledOnce()
      const output = JSON.parse(console.log.mock.calls[0][0])
      expect(output).toMatchObject({
        level: 'info',
        message: 'test message',
        service: 'repready',
        userId: 'u123',
      })
      expect(output.timestamp).toBeDefined()
    })
  })

  describe('error()', () => {
    it('emits to stderr and serializes error objects', () => {
      const err = new Error('boom')
      err.code = 'ERR_TEST'
      logger.error('Something failed', { error: err, route: '/api/test' })

      expect(console.error).toHaveBeenCalledOnce()
      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.level).toBe('error')
      expect(output.message).toBe('Something failed')
      expect(output.route).toBe('/api/test')
      expect(output.error).toMatchObject({
        name: 'Error',
        message: 'boom',
        code: 'ERR_TEST',
      })
      expect(output.error.stack).toBeDefined()
    })
  })

  describe('warn()', () => {
    it('emits to stderr', () => {
      logger.warn('Rate limit near', { remaining: 2 })

      expect(console.error).toHaveBeenCalledOnce()
      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.level).toBe('warn')
      expect(output.remaining).toBe(2)
    })
  })

  describe('debug()', () => {
    it('emits in test/development (non-production)', () => {
      logger.debug('Debug info', { detail: true })

      expect(console.log).toHaveBeenCalledOnce()
      const output = JSON.parse(console.log.mock.calls[0][0])
      expect(output.level).toBe('debug')
    })
  })

  describe('serializeError edge cases', () => {
    it('handles string errors', () => {
      logger.error('String error', { error: 'plain string error' })

      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.error).toEqual({ message: 'plain string error' })
    })

    it('handles null/undefined error gracefully', () => {
      logger.error('No error object', { error: null })

      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.error).toBeUndefined()
    })

    it('handles errors with status code', () => {
      const err = new Error('Not Found')
      err.status = 404
      logger.error('HTTP error', { error: err })

      const output = JSON.parse(console.error.mock.calls[0][0])
      expect(output.error.status).toBe(404)
    })
  })

  describe('JSON structure', () => {
    it('always includes timestamp, level, message, and service', () => {
      logger.info('minimal')

      const output = JSON.parse(console.log.mock.calls[0][0])
      expect(output).toHaveProperty('timestamp')
      expect(output).toHaveProperty('level', 'info')
      expect(output).toHaveProperty('message', 'minimal')
      expect(output).toHaveProperty('service', 'repready')
    })

    it('context is not required', () => {
      logger.info('no context')

      expect(console.log).toHaveBeenCalledOnce()
      const output = JSON.parse(console.log.mock.calls[0][0])
      expect(output.message).toBe('no context')
    })
  })
})
