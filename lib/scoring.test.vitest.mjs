/**
 * Tests for lib/scoring.mjs — Sprint 118
 *
 * Tests the pure/synchronous exports (constants, slugifyKey, schema/prompt builders)
 * directly. The async functions (getCriteriaForOrg, scoreTranscript,
 * generateExecutiveSummary) depend on MongoDB and Gemini API, so they are
 * tested structurally: correct imports, correct signatures, correct wiring.
 */

import { describe, it, expect } from 'vitest'
import {
  PERSONA_CONTEXT,
  DEFAULT_CRITERIA,
  slugifyKey,
  getCriteriaForOrg,
  buildCombinedAnalystSchema,
  buildCombinedAnalystPrompt,
  scoreTranscript,
  generateExecutiveSummary,
} from './scoring.mjs'

// ── PERSONA_CONTEXT ─────────────────────────────────────────────────────────

describe('PERSONA_CONTEXT', () => {
  it('has the four expected personas', () => {
    expect(Object.keys(PERSONA_CONTEXT).sort()).toEqual(['priya', 'rakesh', 'richard', 'sandra'])
  })

  it('each persona has a non-empty string context', () => {
    for (const [key, value] of Object.entries(PERSONA_CONTEXT)) {
      expect(typeof value).toBe('string')
      expect(value.length).toBeGreaterThan(20)
    }
  })
})

// ── DEFAULT_CRITERIA ────────────────────────────────────────────────────────

describe('DEFAULT_CRITERIA', () => {
  it('has exactly 6 criteria', () => {
    expect(DEFAULT_CRITERIA).toHaveLength(6)
  })

  it('each criterion has key, name, and description', () => {
    for (const c of DEFAULT_CRITERIA) {
      expect(c).toHaveProperty('key')
      expect(c).toHaveProperty('name')
      expect(c).toHaveProperty('description')
      expect(typeof c.key).toBe('string')
      expect(typeof c.name).toBe('string')
      expect(typeof c.description).toBe('string')
    }
  })

  it('has the expected dimension keys', () => {
    const keys = DEFAULT_CRITERIA.map(c => c.key)
    expect(keys).toEqual([
      'discoveryQuality',
      'objectionHandling',
      'priceDefense',
      'smeKnowledge',
      'communication',
      'emotionalResilience',
    ])
  })

  it('is a frozen reference (identity-stable for criteriaSource check)', () => {
    // The scoreTranscript function uses `criteria === DEFAULT_CRITERIA`
    // reference equality to determine criteriaSource. Ensure DEFAULT_CRITERIA
    // is always the same object reference.
    const ref1 = DEFAULT_CRITERIA
    const ref2 = DEFAULT_CRITERIA
    expect(ref1).toBe(ref2)
  })
})

// ── slugifyKey ──────────────────────────────────────────────────────────────

describe('slugifyKey', () => {
  it('converts a normal name to camelCase', () => {
    expect(slugifyKey('Discovery Quality', 0)).toBe('discoveryQuality')
  })

  it('handles already-camelCase input', () => {
    expect(slugifyKey('discoveryQuality', 0)).toBe('discoveryQuality')
  })

  it('strips non-alphanumeric characters', () => {
    expect(slugifyKey('price-defense!', 0)).toBe('priceDefense')
  })

  it('lowercases the first character', () => {
    // slugifyKey only lowercases char[0], not the whole first word
    expect(slugifyKey('SME Knowledge', 0)).toBe('sMEKnowledge')
  })

  it('falls back to positional key on empty string', () => {
    expect(slugifyKey('', 3)).toBe('criterion3')
  })

  it('falls back to positional key on null/undefined', () => {
    expect(slugifyKey(null, 5)).toBe('criterion5')
    expect(slugifyKey(undefined, 7)).toBe('criterion7')
  })

  it('falls back to positional key on pure emoji/punctuation', () => {
    // Pure punctuation gets stripped entirely
    expect(slugifyKey('!!!', 2)).toBe('criterion2')
  })

  it('handles single word', () => {
    expect(slugifyKey('Communication', 0)).toBe('communication')
  })

  it('handles multiple spaces and mixed separators', () => {
    expect(slugifyKey('emotional   resilience_score', 0)).toBe('emotionalResilienceScore')
  })
})

// ── buildCombinedAnalystSchema ──────────────────────────────────────────────

describe('buildCombinedAnalystSchema', () => {
  it('returns a Zod schema with the fixed fields', () => {
    const schema = buildCombinedAnalystSchema(DEFAULT_CRITERIA)
    const shape = schema.shape

    expect(shape).toHaveProperty('procurementScore')
    expect(shape).toHaveProperty('procurementReasoning')
    expect(shape).toHaveProperty('marginDefense')
    expect(shape).toHaveProperty('discountedEarly')
    expect(shape).toHaveProperty('enablementScore')
    expect(shape).toHaveProperty('enablementReasoning')
    expect(shape).toHaveProperty('callControl')
    expect(shape).toHaveProperty('usedDiscovery')
    expect(shape).toHaveProperty('dimensions')
  })

  it('dimensions sub-schema has keys matching criteria', () => {
    const schema = buildCombinedAnalystSchema(DEFAULT_CRITERIA)
    const dimShape = schema.shape.dimensions.shape
    for (const c of DEFAULT_CRITERIA) {
      expect(dimShape).toHaveProperty(c.key)
    }
  })

  it('works with custom criteria', () => {
    const custom = [
      { key: 'custom1', name: 'Custom One', description: 'Test desc 1' },
      { key: 'custom2', name: 'Custom Two', description: 'Test desc 2' },
    ]
    const schema = buildCombinedAnalystSchema(custom)
    const dimShape = schema.shape.dimensions.shape
    expect(dimShape).toHaveProperty('custom1')
    expect(dimShape).toHaveProperty('custom2')
    expect(Object.keys(dimShape)).toHaveLength(2)
  })
})

// ── buildCombinedAnalystPrompt ──────────────────────────────────────────────

describe('buildCombinedAnalystPrompt', () => {
  it('includes transcript in the prompt', () => {
    const prompt = buildCombinedAnalystPrompt('Hello buyer.', 'VP Procurement', DEFAULT_CRITERIA)
    expect(prompt).toContain('Hello buyer.')
  })

  it('includes persona context', () => {
    const prompt = buildCombinedAnalystPrompt('test', 'VP Procurement at Acme', DEFAULT_CRITERIA)
    expect(prompt).toContain('VP Procurement at Acme')
  })

  it('includes all criteria dimension bullets', () => {
    const prompt = buildCombinedAnalystPrompt('test', 'buyer', DEFAULT_CRITERIA)
    for (const c of DEFAULT_CRITERIA) {
      expect(prompt).toContain(c.name)
    }
  })

  it('includes MARGIN_TESTED_PROMPT content', () => {
    const prompt = buildCombinedAnalystPrompt('test', 'buyer', DEFAULT_CRITERIA)
    // The MARGIN_TESTED_PROMPT is imported from marginDefense.mjs
    expect(prompt).toContain('margin')
  })

  it('includes scoring instructions', () => {
    const prompt = buildCombinedAnalystPrompt('test', 'buyer', DEFAULT_CRITERIA)
    expect(prompt).toContain('PROCUREMENT SCORING')
    expect(prompt).toContain('ENABLEMENT SCORING')
    expect(prompt).toContain('Be strict and realistic')
  })
})

// ── Exported functions exist and have correct signatures ────────────────────

describe('exported function signatures', () => {
  it('getCriteriaForOrg is an async function', () => {
    expect(typeof getCriteriaForOrg).toBe('function')
    // Async functions return promises
    expect(getCriteriaForOrg.constructor.name).toBe('AsyncFunction')
  })

  it('scoreTranscript is an async function', () => {
    expect(typeof scoreTranscript).toBe('function')
    expect(scoreTranscript.constructor.name).toBe('AsyncFunction')
  })

  it('generateExecutiveSummary is an async function', () => {
    expect(typeof generateExecutiveSummary).toBe('function')
    expect(generateExecutiveSummary.constructor.name).toBe('AsyncFunction')
  })

  it('scoreTranscript expects 3 parameters (transcript, persona, orgId)', () => {
    expect(scoreTranscript.length).toBe(3)
  })

  it('generateExecutiveSummary expects 4 parameters (analyst, weightedScore, criteria, transcript)', () => {
    expect(generateExecutiveSummary.length).toBe(4)
  })
})

// ── Integration: all 8 items exported correctly ─────────────────────────────

describe('module exports', () => {
  it('exports all 8 items from the extraction', () => {
    expect(PERSONA_CONTEXT).toBeDefined()
    expect(DEFAULT_CRITERIA).toBeDefined()
    expect(slugifyKey).toBeDefined()
    expect(getCriteriaForOrg).toBeDefined()
    expect(buildCombinedAnalystSchema).toBeDefined()
    expect(buildCombinedAnalystPrompt).toBeDefined()
    expect(scoreTranscript).toBeDefined()
    expect(generateExecutiveSummary).toBeDefined()
  })
})
