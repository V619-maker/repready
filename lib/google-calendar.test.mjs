// Tests for lib/google-calendar.mjs
import {
  buildAuthUrl,
  matchEventsToDeal,
  buildPrepLink,
  signState,
  verifyState,
  getCalendarConfig,
} from './google-calendar.mjs'

let passed = 0, failed = 0
function assert(cond, msg) {
  if (cond) { passed++; console.log(`ok - ${msg}`) }
  else { failed++; console.error(`FAIL - ${msg}`) }
}

// ── buildAuthUrl ────────────────────────────────────────────────────────
{
  const url = buildAuthUrl('client123', 'https://example.com/callback', 'state_abc')
  assert(url.includes('client_id=client123'), 'buildAuthUrl includes client_id')
  assert(url.includes('redirect_uri='), 'buildAuthUrl includes redirect_uri')
  assert(url.includes('state=state_abc'), 'buildAuthUrl includes state')
  assert(url.includes('access_type=offline'), 'buildAuthUrl requests offline access')
  assert(url.includes('scope='), 'buildAuthUrl includes scope')
}

// ── signState / verifyState ─────────────────────────────────────────────
{
  const secret = 'test-secret-key'
  const payload = { workspaceId: 'ws_123', email: 'test@example.com', ts: Date.now() }
  const signed = signState(secret, payload)
  assert(typeof signed === 'string' && signed.length > 0, 'signState returns a non-empty string')

  const verified = verifyState(secret, signed)
  assert(verified !== null, 'verifyState returns payload for valid signature')
  assert(verified.workspaceId === 'ws_123', 'verifyState preserves workspaceId')
  assert(verified.email === 'test@example.com', 'verifyState preserves email')

  const tampered = verifyState('wrong-secret', signed)
  assert(tampered === null, 'verifyState rejects wrong secret')

  const garbage = verifyState(secret, 'not-valid-base64url')
  assert(garbage === null, 'verifyState rejects garbage input')
}

// ── matchEventsToDeal ───────────────────────────────────────────────────
{
  const events = [
    { id: 'e1', summary: 'Call with Acme', attendees: [{ email: 'buyer@acme.com' }] },
    { id: 'e2', summary: 'Team standup', attendees: [{ email: 'coworker@mycompany.com' }] },
    { id: 'e3', summary: 'No attendees', attendees: [] },
  ]
  const deals = [
    { id: 'd1', name: 'Acme Deal', amount: 50000, stage: 'Proposal', contactEmail: 'buyer@acme.com' },
    { id: 'd2', name: 'Beta Deal', amount: 30000, stage: 'Discovery', contacts: [{ email: 'other@beta.com' }] },
  ]

  const result = matchEventsToDeal(events, deals)
  assert(result.length === 3, 'matchEventsToDeal returns all events')
  assert(result[0].matchedDeal?.id === 'd1', 'e1 matches d1 via contactEmail')
  assert(result[1].matchedDeal === null, 'e2 has no matching deal')
  assert(result[2].matchedDeal === null, 'e3 (no attendees) has no match')

  // Case insensitive matching
  const events2 = [{ id: 'e4', summary: 'Case test', attendees: [{ email: 'BUYER@ACME.COM' }] }]
  const result2 = matchEventsToDeal(events2, deals)
  assert(result2[0].matchedDeal?.id === 'd1', 'email matching is case-insensitive')

  // No deals
  const result3 = matchEventsToDeal(events, [])
  assert(result3.every(e => e.matchedDeal === null), 'empty deals array → all null matches')
  const result4 = matchEventsToDeal(events, null)
  assert(result4.every(e => e.matchedDeal === null), 'null deals → all null matches')
}

// ── buildPrepLink ───────────────────────────────────────────────────────
{
  const event = { id: 'evt_123', summary: 'Quarterly Review', start: '2026-12-05T10:00:00Z' }
  const link = buildPrepLink('https://repready.site', event, 'deal_456')
  assert(link.startsWith('https://repready.site/deck?'), 'buildPrepLink uses correct base URL')
  assert(link.includes('prep=evt_123'), 'buildPrepLink includes prep param')
  assert(link.includes('deal=deal_456'), 'buildPrepLink includes deal param')
  assert(link.includes('meeting=Quarterly+Review') || link.includes('meeting=Quarterly%20Review'), 'buildPrepLink includes meeting name')
  assert(link.includes('meetingTime='), 'buildPrepLink includes meeting time')

  const linkNoDeal = buildPrepLink('https://repready.site', event, null)
  assert(!linkNoDeal.includes('deal='), 'buildPrepLink omits deal when null')
}

// ── getCalendarConfig ───────────────────────────────────────────────────
{
  // Without env vars set, should return configured: false
  const config = getCalendarConfig()
  assert(config.configured === false || config.configured === true, 'getCalendarConfig returns a configured boolean')
}

// ── Summary ─────────────────────────────────────────────────────────────
console.log(`\ngoogle-calendar: ${passed} assertions passed${failed ? `, ${failed} FAILED` : ''}`)
if (failed) process.exit(1)
