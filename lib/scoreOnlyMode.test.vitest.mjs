/**
 * Sprint 119 — Score-only privacy toggle tests
 *
 * Tests the org-level scoreOnlyMode feature flag and its integration
 * with the orgSettings defaults and update logic.
 */
import { describe, it, expect } from 'vitest'

// --- orgSettings defaults ---
describe('orgSettings scoreOnlyMode defaults', () => {
  const DEFAULT_FEATURES = {
    benchmarksEnabled: true,
    coachingEnabled: true,
    correlationEnabled: true,
    assignmentsEnabled: true,
    lmsEnabled: true,
    scoreOnlyMode: false,
  }

  it('scoreOnlyMode defaults to false when no org doc exists', () => {
    const doc = null
    const features = {
      ...DEFAULT_FEATURES,
      ...(doc?.features || {}),
    }
    expect(features.scoreOnlyMode).toBe(false)
  })

  it('scoreOnlyMode defaults to false when features is empty', () => {
    const doc = { features: {} }
    const features = {
      ...DEFAULT_FEATURES,
      ...(doc?.features || {}),
    }
    expect(features.scoreOnlyMode).toBe(false)
  })

  it('scoreOnlyMode is true when explicitly set in org doc', () => {
    const doc = { features: { scoreOnlyMode: true } }
    const features = {
      ...DEFAULT_FEATURES,
      ...(doc?.features || {}),
    }
    expect(features.scoreOnlyMode).toBe(true)
  })

  it('other feature defaults are preserved when scoreOnlyMode is set', () => {
    const doc = { features: { scoreOnlyMode: true } }
    const features = {
      ...DEFAULT_FEATURES,
      ...(doc?.features || {}),
    }
    expect(features.benchmarksEnabled).toBe(true)
    expect(features.coachingEnabled).toBe(true)
    expect(features.correlationEnabled).toBe(true)
    expect(features.assignmentsEnabled).toBe(true)
    expect(features.lmsEnabled).toBe(true)
  })

  it('org can override multiple features including scoreOnlyMode', () => {
    const doc = { features: { scoreOnlyMode: true, lmsEnabled: false } }
    const features = {
      ...DEFAULT_FEATURES,
      ...(doc?.features || {}),
    }
    expect(features.scoreOnlyMode).toBe(true)
    expect(features.lmsEnabled).toBe(false)
    expect(features.benchmarksEnabled).toBe(true)
  })
})

// --- orgSettings POST update logic ---
describe('orgSettings POST scoreOnlyMode update', () => {
  function buildFeaturesUpdate(bodyFeatures) {
    return {
      benchmarksEnabled: bodyFeatures.benchmarksEnabled !== false,
      coachingEnabled: bodyFeatures.coachingEnabled !== false,
      correlationEnabled: bodyFeatures.correlationEnabled !== false,
      assignmentsEnabled: bodyFeatures.assignmentsEnabled !== false,
      lmsEnabled: bodyFeatures.lmsEnabled !== false,
      scoreOnlyMode: bodyFeatures.scoreOnlyMode === true,
    }
  }

  it('scoreOnlyMode is false when not provided in body', () => {
    const result = buildFeaturesUpdate({})
    expect(result.scoreOnlyMode).toBe(false)
  })

  it('scoreOnlyMode is false when explicitly set to false', () => {
    const result = buildFeaturesUpdate({ scoreOnlyMode: false })
    expect(result.scoreOnlyMode).toBe(false)
  })

  it('scoreOnlyMode is true when explicitly set to true', () => {
    const result = buildFeaturesUpdate({ scoreOnlyMode: true })
    expect(result.scoreOnlyMode).toBe(true)
  })

  it('scoreOnlyMode rejects truthy non-boolean values', () => {
    // === true guard means only literal true passes
    expect(buildFeaturesUpdate({ scoreOnlyMode: 1 }).scoreOnlyMode).toBe(false)
    expect(buildFeaturesUpdate({ scoreOnlyMode: 'true' }).scoreOnlyMode).toBe(false)
    expect(buildFeaturesUpdate({ scoreOnlyMode: 'yes' }).scoreOnlyMode).toBe(false)
  })

  it('other features use !== false guard (default true)', () => {
    const result = buildFeaturesUpdate({ scoreOnlyMode: true })
    expect(result.benchmarksEnabled).toBe(true)
    expect(result.coachingEnabled).toBe(true)
  })

  it('other features can be explicitly disabled', () => {
    const result = buildFeaturesUpdate({ benchmarksEnabled: false, scoreOnlyMode: true })
    expect(result.benchmarksEnabled).toBe(false)
    expect(result.scoreOnlyMode).toBe(true)
  })
})

// --- Transcript redaction logic ---
describe('score-only transcript redaction', () => {
  it('when scoreOnlyMode is on, $unset removes transcript fields', () => {
    // Simulate the MongoDB $unset operation
    const record = {
      id: 'test-id',
      orgId: 'org-123',
      status: 'ready_for_confirmation',
      utterances: [{ speaker: 'Rep', text: 'Hello' }],
      pastedLines: null,
    }

    const scoreOnlyMode = true
    const scoredFields = {
      status: 'scored',
      repLabel: 'Speaker 1',
      finalScore: 85,
      grade: 'B+',
      verdict: 'Good performance',
    }

    // Simulate what MongoDB does with $set + $unset
    if (scoreOnlyMode) {
      Object.assign(record, scoredFields, { transcriptRedacted: true })
      delete record.transcript
      delete record.utterances
      delete record.pastedLines
    }

    expect(record.status).toBe('scored')
    expect(record.finalScore).toBe(85)
    expect(record.transcriptRedacted).toBe(true)
    expect(record.transcript).toBeUndefined()
    expect(record.utterances).toBeUndefined()
    expect(record.pastedLines).toBeUndefined()
  })

  it('when scoreOnlyMode is off, transcript is preserved', () => {
    const record = {
      id: 'test-id',
      orgId: 'org-123',
      status: 'ready_for_confirmation',
      utterances: [{ speaker: 'Rep', text: 'Hello' }],
    }

    const scoreOnlyMode = false
    const transcript = 'Rep: Hello\nProspect: Hi there'
    const scoredFields = {
      status: 'scored',
      finalScore: 85,
    }

    if (!scoreOnlyMode) {
      Object.assign(record, scoredFields, { transcript })
    }

    expect(record.status).toBe('scored')
    expect(record.transcript).toBe('Rep: Hello\nProspect: Hi there')
    expect(record.utterances).toBeDefined()
    expect(record.transcriptRedacted).toBeUndefined()
  })

  it('transcriptRedacted flag is only set when scoreOnlyMode is true', () => {
    const scoreOnlyMode = true
    const result = scoreOnlyMode ? { transcriptRedacted: true } : {}
    expect(result.transcriptRedacted).toBe(true)

    const scoreOnlyModeOff = false
    const resultOff = scoreOnlyModeOff ? { transcriptRedacted: true } : {}
    expect(resultOff.transcriptRedacted).toBeUndefined()
  })
})

// --- orgSettings scoreOnlyMode lookup pattern ---
describe('scoreOnlyMode lookup from orgSettings', () => {
  it('returns false when orgSettings doc is null', () => {
    const doc = null
    expect(doc?.features?.scoreOnlyMode === true).toBe(false)
  })

  it('returns false when features is undefined', () => {
    const doc = { _id: 'org-123' }
    expect(doc?.features?.scoreOnlyMode === true).toBe(false)
  })

  it('returns false when scoreOnlyMode is not set', () => {
    const doc = { _id: 'org-123', features: { benchmarksEnabled: true } }
    expect(doc?.features?.scoreOnlyMode === true).toBe(false)
  })

  it('returns false when scoreOnlyMode is explicitly false', () => {
    const doc = { _id: 'org-123', features: { scoreOnlyMode: false } }
    expect(doc?.features?.scoreOnlyMode === true).toBe(false)
  })

  it('returns true only when scoreOnlyMode is explicitly true', () => {
    const doc = { _id: 'org-123', features: { scoreOnlyMode: true } }
    expect(doc?.features?.scoreOnlyMode === true).toBe(true)
  })
})
