/**
 * Tests for lib/logger.mjs — structured JSON logger.
 *
 * Tests:
 * - serializeError handles null, string, and Error objects
 * - Stream routing (error/warn → stderr, info/debug → stdout)
 * - JSON output structure
 * - logger.info / logger.error / logger.warn / logger.debug API
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { logger } from './logger.mjs'

describe('logger', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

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

      // In test env (NODE_ENV !== 'production'), debug should emit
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
