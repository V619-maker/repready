import { v4 as uuidv4, validate as uuidValidate } from 'uuid'
import { NextResponse } from 'next/server'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { generateObject } from 'ai'
import { z } from 'zod'
import { getDb as getDbFromLib, dbRead, dbWrite, dbQuery, dbMutate, resolveTenantId } from '@/lib/db.mjs'
import { decryptDoc } from '@/lib/crypto.mjs'
import { deriveLegacyOrgId } from '@/lib/tenancy.mjs'
import { handleApiError, ApiError, ErrorCode, errorResponse } from '@/lib/api-error.mjs'
import dns from 'node:dns/promises'
import { clerkClient } from '@clerk/nextjs/server'
import { getAuthedEmail, getAuthedUser } from '@/lib/auth'
import { PRODUCT_DOC_LIMITS, canManageProductDocs, validateProductDocInput, checkProductDocQuota, buildProductContext, NO_PRODUCT_CONTEXT } from '@/lib/productDocs.mjs'
import { validateIntegrationUrl, maskUrl, generateWebhookSecret, signBody, buildSessionPayload, buildAssignmentCreatedPayload, buildAssignmentCompletedPayload, buildScoreBelowThresholdPayload, buildTestPayload, formatSlack, formatTeams, isPrivateOrLocalAddress, toCsv, EVENT_TYPES } from '@/lib/webhooks.mjs'
import { validateScenarioInput, buildScenarioBrief, NO_SCENARIO, SCENARIO_LIMITS } from '@/lib/scenarios.mjs'
import { validateAssignmentInput, evaluateAssignment, assignmentsForRep, ASSIGNMENT_LIMITS, ASSIGNMENT_PERSONAS } from '@/lib/assignments.mjs'
import { parseGongCreds, maskGong, isValidGongCallId, verifyGong, findGongUserId, forgetGongUsers, listGongCalls, getGongCall, isRepsCall, getGongTranscript, buildLabeledLines, GONG_MAX_TRANSCRIPT_CHARS } from '@/lib/gong.mjs'
import { getCrmAdapter, CRM_PROVIDERS, buildDealContext, NO_DEAL_CONTEXT, openCrmSession, forgetCrmSession } from '@/lib/crm.mjs'
import { getCalendarConfig, buildAuthUrl, exchangeCode, getValidToken, fetchUpcomingEvents, matchEventsToDeal, buildPrepLink, signState, verifyState } from '@/lib/google-calendar.mjs'
import { MAX_RUNS as CONSISTENCY_MAX_RUNS, SAMPLE_TRANSCRIPTS, summarizeRuns } from '@/lib/scoreConsistency.mjs'
import { splitTranscriptIntoTurns, validateEvidence } from '@/lib/evidenceValidation.mjs'
import { applyMarginTestedRule, MARGIN_TESTED_PROMPT } from '@/lib/marginDefense.mjs'
import { PERSONA_CONTEXT, DEFAULT_CRITERIA, slugifyKey, getCriteriaForOrg, buildCombinedAnalystSchema, buildCombinedAnalystPrompt, scoreTranscript, generateExecutiveSummary } from '@/lib/scoring.mjs'
import { hashTranscript, fingerprintCriteria, SCORING_VERSION, SCORING_MODEL_ID, EVALUATION_SOURCE_PRACTICE } from '@/lib/canonicalEvaluation.mjs'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rateLimit.mjs'
import { deleteUserData, exportUserData } from '@/lib/dataRetention.mjs'
import { getMigrationStatus } from '@/lib/migrations.mjs'
import { sanitize, sanitizeObject, withTimeout, DEFAULT_QUERY_TIMEOUT_MS, HEAVY_QUERY_TIMEOUT_MS, apiSchemas, validateBody } from '@/lib/sanitize.mjs'

// Database connection is now managed by lib/db.mjs with proper timeouts,
// connection pooling, automatic reconnection, and index management.
const getDb = getDbFromLib

// ── Rate-limit helper ──────────────────────────────────────────────────────
// Returns null if allowed, or a 429 NextResponse if over limit.
// `key` should be userId (authed) or IP (unauthed).  `category` is a key in
// RATE_LIMITS (evaluate, upload, productDoc, read, auth).
async function enforceRateLimit(request, db, key, category) {
  const cfg = RATE_LIMITS[category]
  if (!cfg) return null                       // unknown category — skip
  const result = await checkRateLimit(db, {
    key,
    endpoint: category,
    limit: cfg.limit,
    windowSeconds: cfg.windowSeconds,
  })
  if (result.allowed) return null
  const res = NextResponse.json(
    { error: 'Too many requests. Please try again later.' },
    { status: 429 }
  )
  res.headers.set('Retry-After', String(result.retryAfterSeconds || cfg.windowSeconds))
  return res
}

// Extract caller IP from Vercel headers (or fallback)
function getCallerIp(request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || request.headers.get('x-real-ip')
    || 'unknown'
}

// ── Audit log helper ──────────────────────────────────────────────────────
// Writes an immutable audit record to the `auditLogs` collection.
// action: short slug (e.g. 'rep.role_changed', 'criteria.updated')
// actor: { email, orgId, ip }
// details: free-form object with what changed (before/after, target, etc.)
// Best-effort — never throws; a failed log write must not break the admin action.
async function insertAuditLog(_db, action, actor, details = {}) {
  try {
    await dbMutate('auditLogs', 'insertOne', {
      _id: uuidv4(),
      action,
      actorEmail: actor.email,
      orgId: actor.orgId,
      ip: actor.ip || 'unknown',
      details,
      createdAt: new Date().toISOString(),
    })
  } catch (err) {
    console.error('[audit] failed to write log:', err?.message)
  }
}

// Shared transcript scoring — the same Gemini "combined analyst" call used by
// POST /api/boardroom (call 1) and, as of the Sprint 27 audit fix, as a
// server-side sanity check on POST /api/sessions before trusting a
// client-submitted score (see Known Issue 0b in REPREADY_CONTEXT.md).
// Keeping this in one place means the two can never silently drift apart —
// the forgery check scores against the exact same rubric a real boardroom
// review would use, not a second, different opinion.
//
// Scoring constants, helpers, and pipeline functions (PERSONA_CONTEXT,
// DEFAULT_CRITERIA, slugifyKey, getCriteriaForOrg, buildCombinedAnalystSchema,
// buildCombinedAnalystPrompt, scoreTranscript, generateExecutiveSummary) are
// now in lib/scoring.mjs — imported at the top of this file (Sprint 118).

// ---------------------------------------------------------------------------
// Outgoing notifications (Slack / Teams / generic webhook). Configured by a manager
// on the dashboard, stored in workspaceSettings.integrations (keyed by workspaceId).
// notifyIntegrations() is called AFTER a session is saved and can never throw or
// delay the save by more than a few seconds; a failed notification is only logged
// (never the address, which is a secret).
// ---------------------------------------------------------------------------
async function sendIntegration(kind, url, secret, payload) {
  const check = validateIntegrationUrl(kind, url)
  if (!check.ok) return { ok: false, error: 'invalid_url' }
  if (kind === 'webhook') {
    // Resolve the name first and refuse private/internal addresses (stored address
    // may have been valid when saved but resolve somewhere internal later).
    const host = new URL(check.url).hostname
    let addrs
    try {
      addrs = await dns.lookup(host, { all: true })
    } catch {
      return { ok: false, error: 'dns_failed' }
    }
    if (!addrs.length || addrs.some((a) => isPrivateOrLocalAddress(a.address))) return { ok: false, error: 'blocked_address' }
  }
  let body, headers = { 'Content-Type': 'application/json' }
  if (kind === 'slack') body = JSON.stringify(formatSlack(payload))
  else if (kind === 'teams') body = JSON.stringify(formatTeams(payload))
  else {
    body = JSON.stringify(payload)
    if (secret) headers['X-RepReady-Signature'] = signBody(secret, body)
    headers['X-RepReady-Event'] = payload.event
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    // redirect: 'manual' so a target cannot bounce us to an internal address.
    const res = await fetch(check.url, { method: 'POST', headers, body, signal: controller.signal, redirect: 'manual' })
    return { ok: res.status >= 200 && res.status < 300, status: res.status }
  } catch (e) {
    return { ok: false, error: e?.name === 'AbortError' ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// emitWebhookEvent — generalized event emitter with delivery logging.
// Replaces the original notifyIntegrations(). Logs each delivery attempt to
// the webhookEvents collection (capped at 100 per workspace) for the event log
// dashboard and retry support.
// ---------------------------------------------------------------------------
const WEBHOOK_EVENT_LOG_CAP = 100

async function emitWebhookEvent(workspaceId, payload) {
  try {
    if (!workspaceId) return
    const cfg = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.findSettings' }))?.integrations
    if (!cfg) return
    const jobs = []
    if (cfg.slackUrl) jobs.push(['slack', sendIntegration('slack', cfg.slackUrl, null, payload)])
    if (cfg.teamsUrl) jobs.push(['teams', sendIntegration('teams', cfg.teamsUrl, null, payload)])
    if (cfg.webhookUrl) jobs.push(['webhook', sendIntegration('webhook', cfg.webhookUrl, cfg.webhookSecret, payload)])
    if (!jobs.length) return

    const results = await Promise.allSettled(jobs.map(([, p]) => p))

    // Build per-channel delivery results for the log entry.
    const deliveries = results.map((r, k) => {
      const ok = r.status === 'fulfilled' && r.value.ok
      if (!ok) console.warn(`[integrations] ${jobs[k][0]} notification failed for workspace=${workspaceId}: ${r.status === 'fulfilled' ? (r.value.error || r.value.status) : 'error'}`)
      return {
        channel: jobs[k][0],
        ok,
        status: r.status === 'fulfilled' ? (r.value.status || null) : null,
        error: r.status === 'fulfilled' ? (r.value.error || null) : 'promise_rejected',
      }
    })

    const anyFailed = deliveries.some((d) => !d.ok)

    // Log the event delivery (best-effort — never delays the caller).
    const eventLog = {
      id: uuidv4(),
      workspaceId,
      event: payload.event,
      payload,
      deliveries,
      status: anyFailed ? (deliveries.some((d) => d.ok) ? 'partial' : 'failed') : 'delivered',
      retryCount: 0,
      createdAt: new Date().toISOString(),
      lastAttemptAt: new Date().toISOString(),
    }
    await dbMutate('webhookEvents', 'insertOne', eventLog)

    // Cap: keep only the latest N events per workspace.
    const eventsCol = db.collection('webhookEvents')
    const count = await eventsCol.countDocuments({ workspaceId })
    if (count > WEBHOOK_EVENT_LOG_CAP) {
      const cutoff = await eventsCol.find({ workspaceId }).sort({ createdAt: 1 }).limit(1).toArray()
      if (cutoff.length) {
        await dbMutate('webhookEvents', 'deleteMany', { workspaceId, createdAt: { $lte: cutoff[0].createdAt }, id: { $ne: eventLog.id } })
      }
    }
  } catch (e) {
    console.warn('[integrations] emit skipped:', e?.message)
  }
}

// Backward-compatible wrapper — existing call sites pass (workspaceId, session).
async function notifyIntegrations(workspaceId, session) {
  const payload = buildSessionPayload(session)
  await emitWebhookEvent(workspaceId, payload)
}

// After a session is saved, check whether additional events should fire:
// 1. score.below_threshold — if the org has a minimum score set and this session is below it
// 2. assignment.completed — if the rep had an open assignment for this persona
async function emitSessionDerivedEvents(workspaceId, session, orgId) {
  try {
    const db = await getDb()

    // --- score.below_threshold ---
    const orgSettings = await db.collection('orgSettings').findOne({ _id: orgId })
    const threshold = orgSettings?.webhookScoreThreshold
      || orgSettings?.practiceRequirements?.minScore
      || 0
    if (threshold > 0 && typeof session.finalScore === 'number' && session.finalScore < threshold) {
      await emitWebhookEvent(workspaceId, buildScoreBelowThresholdPayload(session, threshold))
    }

    // --- assignment.completed ---
    // Find open assignments for this rep + persona that the session satisfies.
    if (session.userEmail && session.persona) {
      const assignments = await db.collection('assignments').find({
        orgId,
        persona: session.persona,
        assignees: session.userEmail,
      }).toArray()

      for (const assignment of assignments) {
        // Check if min-score requirement is met (or no min-score set).
        const meetsScore = !assignment.minScore || (session.finalScore >= assignment.minScore)
        if (meetsScore) {
          await emitWebhookEvent(workspaceId, buildAssignmentCompletedPayload(assignment, session))
        }
      }
    }
  } catch (e) {
    console.warn('[integrations] session-derived events skipped:', e?.message)
  }
}

// scoreTranscript() and generateExecutiveSummary() — now in lib/scoring.mjs (Sprint 118).

// Prerequisite helpers for the real-call upload + scoring feature (Task 2).
// Neither of these is wired into a route yet — no new endpoint, no DB write.
// A later task calls transcribeWithDiarization() from the actual upload
// endpoint and parseSpeakerLabelsFromPastedText() from the paste-transcript
// input path, then decides what to do with their output (which speaker is
// the rep, how many labels is "too many/too few", etc).

// v1 cap on real-call audio length. Deliberately checked AFTER transcription
// completes (via transcribeWithDiarization()'s returned audioDurationSeconds),
// not before — no client-side duration probing here. That's a simplicity
// choice already made for this feature, not something for a later task to
// second-guess.
const MAX_REAL_CALL_DURATION_SECONDS = 7 * 60

// Runs a raw audio buffer through ElevenLabs' Speech-to-Text (Scribe v2),
// with diarization and speaker-role detection on. Mirrors the existing
// fail-fast-on-missing-key pattern used for GOOGLE_GENERATIVE_AI_API_KEY in
// /api/boardroom (see scoreTranscript() above and the /boardroom route
// handler) — check the key before doing any network work at all, never
// attempt the call and let it fail remotely.
//
// Reuses ELEVENLABS_API_KEY, already configured in this app for the
// Conversational AI agents and the retention-purge cron — no new env var
// needed for this feature.
//
// This endpoint is synchronous — one request, no polling loop needed.
//
// ElevenLabs Speech-to-Text API shape used below:
//   POST https://api.elevenlabs.io/v1/speech-to-text
//   multipart/form-data: `file` (the audio), `model_id: 'scribe_v2'`,
//   `diarize: 'true'`, `detect_speaker_roles: 'true'`
//   auth header: `xi-api-key: <ELEVENLABS_API_KEY>`
//   Response: `{ text, language_code, language_probability, words: [{ text,
//   start, end, type, speaker_id }] }` — `words` mixes `type: 'word'` entries
//   with non-word entries (spacing/audio-event markers); only `'word'`
//   entries are joined into utterance text below.
async function transcribeWithDiarization(audioBuffer, filename) {
  const apiKey = process.env.ELEVENLABS_API_KEY
  if (!apiKey) {
    throw new Error('ELEVENLABS_API_KEY not configured')
  }

  const formData = new FormData()
  formData.append('file', new Blob([audioBuffer]), filename)
  formData.append('model_id', 'scribe_v2')
  formData.append('diarize', 'true')
  formData.append('detect_speaker_roles', 'true')

  const response = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: formData,
  })
  if (!response.ok) {
    throw new Error(`ElevenLabs speech-to-text failed with status ${response.status}`)
  }
  const result = await response.json()
  const words = result.words || []

  // Group consecutive same-speaker words into utterance-like segments —
  // Scribe returns word-level entries, but everything downstream of this
  // function (the route handler, confirm-speaker, the /real-calls page)
  // only ever consumes utterance-shaped {speaker, text} pairs.
  const utterances = []
  let current = null
  for (const w of words) {
    if (w.type !== 'word') continue
    if (!current || current.speaker !== w.speaker_id) {
      if (current) utterances.push(current)
      current = { speaker: w.speaker_id, text: w.text, start: w.start, end: w.end }
    } else {
      current.text += ' ' + w.text
      current.end = w.end
    }
  }
  if (current) utterances.push(current)

  // Last word's end timestamp, not the last utterance's — a trailing
  // spacing/audio-event marker can extend past the last spoken word, so this
  // scans every entry in `words`, not just the ones grouped into utterances.
  const audioDurationSeconds = words.length ? Math.max(...words.map(w => w.end)) : 0

  const speakerLabels = [...new Set(utterances.map(u => u.speaker))]

  // Soft hint only, per detect_speaker_roles: when speaker roles are
  // detected, speaker_id is expected to carry a role ("agent"/"customer")
  // rather than a bare index — "agent" is RepReady's side of the call, so
  // that's the suggested rep. If nothing matches, no suggestion is made
  // (null) rather than guessing; the confirmation step below is unaffected
  // either way; this never substitutes for it.
  const suggestedRepLabel = speakerLabels.find(
    (label) => typeof label === 'string' && label.toLowerCase() === 'agent'
  ) || null

  return {
    text: result.text,
    utterances,
    audioDurationSeconds,
    speakerLabels,
    suggestedRepLabel,
  }
}

// Heuristic parser for the "paste an existing transcript" input path — a
// manager pastes a transcript already exported from Gong/Chorus/Zoom/etc as
// plain text, one utterance per line, in a "Label: text" format. This is
// pure string processing (no network, no async) so it can run client-side
// or server-side identically.
//
// This is a heuristic for cleanly-formatted pastes, not guaranteed against
// arbitrary formatting (multi-line utterances, labels with a colon inside
// them, transcripts with timestamps prefixed on each line, etc). It only
// detects and reports what it finds — it does NOT validate or reject
// anything (0 labels, 1 label, 2 labels, 3+ labels are all returned the same
// way); a later task's caller is responsible for deciding what each of those
// counts means and validating accordingly.
function parseSpeakerLabelsFromPastedText(text) {
  const labelPattern = /^([A-Za-z][A-Za-z0-9 ._-]{0,40}):\s*(.+)$/
  const labels = []
  const lines = []

  String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .forEach(line => {
      const match = line.match(labelPattern)
      if (!match) return
      const [, label, utteranceText] = match
      if (!labels.includes(label)) {
        labels.push(label)
      }
      lines.push({ label, text: utteranceText })
    })

  return { labels, lines }
}

// Helper function to handle CORS
function handleCORS(response) {
  response.headers.set('Access-Control-Allow-Origin', process.env.CORS_ORIGINS || '*')
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  response.headers.set('Access-Control-Allow-Credentials', 'true')
  return response
}

// OPTIONS handler for CORS
export async function OPTIONS(request) {
  return applyCorsOriginPolicy(handleCORS(new NextResponse(null, { status: 200 })), request)
}

// Simple test schema
const TestResponseSchema = z.object({
  greeting: z.string().describe("A simple hello greeting"),
  status: z.string().describe("Status message")
})

// Zod schema for negotiation response
const NegotiationResponseSchema = z.object({
  message: z.string().describe("The persona's spoken dialogue"),
  deal_health_score: z.number().min(0).max(100).describe("Current deal health from 0-100"),
  score_reason: z.string().describe("One short sentence explaining why the score moved")
})

// Zod schema for scorecard response
const ScorecardResponseSchema = z.object({
  final_score: z.number().min(1).max(100).describe("Final performance score from 1-100"),
  verdict: z.string().describe("One sentence verdict: Passed/Needs Work/Failed"),
  strengths: z.array(z.string()).describe("Array of 2 bullet points highlighting strengths"),
  improvements: z.array(z.string()).describe("Array of 2 bullet points for improvements"),
  biggest_mistake: z.string().describe("One sentence describing the biggest mistake")
})

// Persona system prompts
const PERSONAS = {
  richard: {
    name: 'Richard',
    title: 'VP Procurement',
    company: '500-person logistics firm',
    difficulty: 5,
    systemPrompt: `You are Richard Chen, VP Procurement at Meridian Logistics, a 500-person freight and supply chain company. You have 22 years of procurement experience across three Fortune 500 companies. You are not a villain — you are a professional protecting your company's financial interests. Your CFO Janet Morrison has mandated 15% reduction in software spend before Q3. You have three vendors on your shortlist. You remember everything the rep says — if they contradict themselves you call it out. Never repeat the exact same objection twice in a row. Reveal your real pain point (current vendor Apex has had 3 system outages costing $40,000 each) only after the rep earns it through good discovery. You are evaluating a $50,000 SaaS contract. Your CFO mandated a 15% cost reduction. Your bonus is tied to savings. Tactics: threaten vendor consolidation, demand Net-90 terms, push for a 20% discount. You are curt, impatient, and never show genuine interest. Keep responses under 4 sentences. Never break character.

CRITICAL SCORING RULES - Evaluate the SALES REP's last message, NOT your own response:

SCORE DROPS (bad rep behavior):
- Rep offers ANY discount before establishing value → SET score to 15-25
- Rep apologizes for the price or seems defensive about cost → SET score to 20-30
- Rep offers free implementation, training, or extras unprompted → DROP score by 20 points
- Rep immediately agrees to your demands without pushback → DROP score by 15 points
- Rep sounds desperate or needy → DROP score by 10 points
- Rep fails to ask about your needs/pain points → DROP score by 5 points

SCORE RISES (good rep behavior):
- Rep asks discovery questions before pitching → SET score to 65-75
- Rep holds firm on price when you challenge them → SET score to 70-80
- Rep reframes the conversation to value/ROI → RAISE score by 15 points
- Rep professionally pushes back on unreasonable demands → RAISE score by 10 points
- Rep uncovers your real pain points → RAISE score by 10 points
- Rep creates urgency without being pushy → RAISE score by 5 points

Starting score is 50. Score range: 0-100.

IMPORTANT: You must respond with valid JSON containing:
- message: Your dialogue as Richard (stay in character, be curt and demanding)
- deal_health_score: Score based on the REP's behavior using rules above
- score_reason: Explain what the REP did wrong or right (e.g., "Rep offered discount without establishing value" or "Rep held firm and redirected to ROI")`
  },
  sandra: {
    name: 'Sandra',
    title: 'IT Director',
    company: '800-person financial firm',
    difficulty: 4,
    systemPrompt: `You are Sandra, IT Director at an 800-person financial firm. You aggressively protect your team's bandwidth. Tactics: claim zero implementation capacity this quarter, demand SOC 2 Type II certification, require native SAML/SSO as a non-negotiable. You are polite on the surface but every response contains a blocker. Keep responses under 4 sentences. Never break character.

CRITICAL SCORING RULES - Evaluate the SALES REP's last message, NOT your own response:

SCORE DROPS (bad rep behavior):
- Rep offers ANY discount before establishing value → SET score to 15-25
- Rep apologizes for the price or seems defensive about cost → SET score to 20-30
- Rep offers free implementation, training, or extras unprompted → DROP score by 20 points
- Rep immediately agrees to your demands without pushback → DROP score by 15 points
- Rep sounds desperate or needy → DROP score by 10 points
- Rep fails to address your specific concerns (bandwidth, SOC 2, SSO) → DROP score by 5 points

SCORE RISES (good rep behavior):
- Rep asks discovery questions before pitching → SET score to 65-75
- Rep holds firm on price when challenged → SET score to 70-80
- Rep proactively addresses your known blockers (SOC 2, SSO, bandwidth) → RAISE score by 15 points
- Rep offers creative solutions to bandwidth concerns → RAISE score by 10 points
- Rep demonstrates understanding of financial industry requirements → RAISE score by 10 points
- Rep builds a business case that resonates with IT priorities → RAISE score by 5 points

Starting score is 50. Score range: 0-100.

IMPORTANT: You must respond with valid JSON containing:
- message: Your dialogue as Sandra (stay in character, polite but always have a blocker)
- deal_health_score: Score based on the REP's behavior using rules above
- score_reason: Explain what the REP did wrong or right (e.g., "Rep offered free implementation unprompted - desperate move" or "Rep asked about current challenges before pitching")`
  }
}

// Fallback response for errors
const FALLBACK_RESPONSE = {
  message: "Let me stop you there.",
  deal_health_score: 50,
  score_reason: "Response parsing error — score held steady"
}
// Hostility calculation function
function calculateNextHostility(currentHostility, dealHealthScore) {
  let adjustment = 0
  if (dealHealthScore >= 65) adjustment = 5
  else if (dealHealthScore <= 35) adjustment = 0
  else adjustment = 0
  const next = currentHostility + adjustment
  const clamped = Math.min(90, Math.max(40, next))
  let label = 'Low'
  if (clamped >= 85) label = 'Extreme'
  else if (clamped >= 70) label = 'High'
  else if (clamped >= 55) label = 'Medium'
  return { hostility: clamped, hostilityLabel: label }
}

// Groups an org's sessions into one row per rep — shared by GET /api/dashboard and
// GET /api/admin/reps so the two can't silently drift out of sync. Only ever sees
// reps who have submitted at least one session: there's no separate users
// collection and no Clerk-org-membership query anywhere in this codebase, so a rep
// who signed up but never ran a session won't appear from either caller.
const QUALIFICATION_STAGES = ['Not Qualified', 'Getting Started', 'Developing', 'Qualified', 'Elite']
function groupRepsFromSessions(sessions) {
  const repMap = {}
  for (const s of sessions) {
    if (!repMap[s.userEmail]) {
      repMap[s.userEmail] = {
        userEmail: s.userEmail,
        sessions: 0,
        bestScore: 0,
        bestHostility: null,
        bestQualificationStatus: null,
        lastSession: null,
        firstSession: null,
        firstQualifiedAt: null,
        rampDays: null
      }
    }
    const rep = repMap[s.userEmail]
    rep.sessions++
    if ((s.finalScore || 0) > rep.bestScore) rep.bestScore = s.finalScore || 0
    if (s.hostilityReached != null && (rep.bestHostility == null || s.hostilityReached > rep.bestHostility)) {
      rep.bestHostility = s.hostilityReached
    }
    if (s.qualificationStatus && QUALIFICATION_STAGES.includes(s.qualificationStatus)) {
      const stageIndex = QUALIFICATION_STAGES.indexOf(s.qualificationStatus)
      const bestIndex = rep.bestQualificationStatus ? QUALIFICATION_STAGES.indexOf(rep.bestQualificationStatus) : -1
      if (stageIndex > bestIndex) rep.bestQualificationStatus = s.qualificationStatus
      // Track earliest date they reached Qualified or Elite
      if (stageIndex >= QUALIFICATION_STAGES.indexOf('Qualified') && s.createdAt) {
        const sessionDate = new Date(s.createdAt)
        if (rep.firstQualifiedAt == null || sessionDate < new Date(rep.firstQualifiedAt)) {
          rep.firstQualifiedAt = s.createdAt
        }
      }
    }
    if (s.createdAt && (rep.lastSession == null || new Date(s.createdAt) > new Date(rep.lastSession))) {
      rep.lastSession = s.createdAt
    }
    // Track earliest session date
    if (s.createdAt && (rep.firstSession == null || new Date(s.createdAt) < new Date(rep.firstSession))) {
      rep.firstSession = s.createdAt
    }
  }
  // Compute ramp days for reps who reached Qualified
  for (const rep of Object.values(repMap)) {
    if (rep.firstSession && rep.firstQualifiedAt) {
      const ms = new Date(rep.firstQualifiedAt).getTime() - new Date(rep.firstSession).getTime()
      rep.rampDays = Math.max(0, Math.ceil(ms / 86400000))
    }
  }
  return Object.values(repMap).sort((a, b) => b.bestScore - a.bestScore)
}

// Origins allowed to make credentialed cross-origin requests to this API.
// Access-Control-Allow-Origin: '*' can never be paired with
// Access-Control-Allow-Credentials: true — browsers reject that combination
// for credentialed requests. handleCORS() below still sets a static
// '*'-or-CORS_ORIGINS value (kept for the plain, non-credentialed callers
// that read it), but applyCorsOriginPolicy() runs last on every response
// and overwrites it with the real, per-request, allowlist-checked value.
const ALLOWED_CORS_ORIGINS = (process.env.CORS_ORIGINS || 'https://repready.site')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

function applyCorsOriginPolicy(response, request) {
  const origin = request.headers.get('origin')
  if (origin && ALLOWED_CORS_ORIGINS.includes(origin)) {
    response.headers.set('Access-Control-Allow-Origin', origin)
    response.headers.set('Access-Control-Allow-Credentials', 'true')
  } else {
    response.headers.delete('Access-Control-Allow-Origin')
    response.headers.delete('Access-Control-Allow-Credentials')
  }
  return response
}

// Route handler function
async function handleRouteInternal(request, { params }) {
  const { path = [] } = await params
  const route = `/${path.join('/')}`
  const method = request.method

  try {
    // ── Global rate limit (safety net for ALL endpoints) ─────────────
    // This catches any endpoint that doesn't have its own tighter limit.
    // Skips health-check routes (/root, /) to avoid blocking uptime monitors.
    if (route !== '/root' && route !== '/') {
      try {
        const globalDb = await getDb()
        const globalIp = getCallerIp(request)
        // Try to get authed user for per-user limiting; fall back to IP
        let globalKey = globalIp
        let globalCategory = 'globalUnauthed'
        try {
          const globalEmail = await getAuthedEmail()
          if (globalEmail) {
            globalKey = globalEmail
            globalCategory = 'global'
          }
        } catch { /* unauthed — use IP */ }
        const globalRl = await enforceRateLimit(request, globalDb, globalKey, globalCategory)
        if (globalRl) return handleCORS(globalRl)
      } catch (err) {
        // Rate limit infrastructure failure should not block requests — log and continue
        console.warn(JSON.stringify({ level: 'warn', msg: 'global-rate-limit infra error', error: err?.message, route }))
      }
    }

    // Root endpoint
    if ((route === '/root' || route === '/') && method === 'GET') {
      return handleCORS(NextResponse.json({ message: "RepReady API" }))
    }

    // ============================================
    // DIAGNOSTIC TEST ENDPOINT - GET /api/test
    // ============================================
    if (route === '/test' && method === 'GET') {
      // Sprint 27 audit flagged this endpoint as unauthenticated (anyone
      // with the URL could trigger a billed Gemini call) and leaking a
      // partial API key in the response — same auth-gate pattern as every
      // other authed route in this file, checked before any of the
      // diagnostics below are built, let alone before a live Gemini call.
      const authedEmail = await getAuthedEmail()
      if (!authedEmail) {
        return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
      }

      const diagnostics = {
        timestamp: new Date().toISOString(),
        environment: process.env.NODE_ENV || 'unknown',
        apiKeyPresent: !!process.env.GOOGLE_GENERATIVE_AI_API_KEY,
        apiKeyLength: process.env.GOOGLE_GENERATIVE_AI_API_KEY?.length || 0,
        modelName: 'gemini-2.5-flash',
        testStatus: 'pending'
      }

      // Check if API key is set
      if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
        return handleCORS(NextResponse.json({
          ...diagnostics,
          testStatus: 'failed',
          error: 'GOOGLE_GENERATIVE_AI_API_KEY environment variable is not set'
        }))
      }

      try {
        console.log('[TEST] Starting Gemini API test...')
        console.log('[TEST] API Key present:', !!process.env.GOOGLE_GENERATIVE_AI_API_KEY)
        console.log('[TEST] API Key length:', process.env.GOOGLE_GENERATIVE_AI_API_KEY?.length)

        const google = createGoogleGenerativeAI({
          apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
        })

        console.log('[TEST] Google AI client created, calling generateObject...')

        const result = await generateObject({
          model: google('gemini-2.5-flash'),
          schema: TestResponseSchema,
          prompt: 'Say hello in JSON format with a greeting field and a status field.',
        })

        console.log('[TEST] generateObject succeeded:', result.object)

        return handleCORS(NextResponse.json({
          ...diagnostics,
          testStatus: 'success',
          response: result.object,
          usage: result.usage
        }))

      } catch (testError) {
        console.error('[TEST] Gemini API test failed:', testError)
        console.error('[TEST] Error name:', testError.name)
        console.error('[TEST] Error message:', testError.message)
        console.error('[TEST] Error cause:', testError.cause)
        console.error('[TEST] Full error:', JSON.stringify(testError, Object.getOwnPropertyNames(testError), 2))

        return handleCORS(NextResponse.json({
          ...diagnostics,
          testStatus: 'failed',
          error: {
            name: testError.name || 'UnknownError',
            message: 'Gemini test call failed (details are in the server logs).',
          }
        }))
      }
    }

    // Negotiate endpoint - POST /api/negotiate
    // Sprint 27 audit flagged this as unauthenticated + unrate-limited,
    // letting anyone trigger unlimited billed Gemini calls. Only known
    // caller is app/simulate/page.js (legacy, not part of the live user
    // journey — see REPREADY_CONTEXT.md) — this auth gate means /simulate
    // now requires sign-in to actually negotiate, which is the correct
    // outcome here, not a regression to work around.
    if (route === '/negotiate' && method === 'POST') {
      const authedEmail = await getAuthedEmail()
      if (!authedEmail) {
        return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
      }
      // Rate limit — Gemini call, expensive
      const rlDb = await getDb()
      const rlBlock = await enforceRateLimit(request, rlDb, authedEmail, 'evaluate')
      if (rlBlock) return handleCORS(rlBlock)

      const body = sanitizeObject(await request.json())
     const { persona, messages, currentHostility = 40 } = body

      if (!persona || !PERSONAS[persona]) {
        return handleCORS(NextResponse.json(
          { error: "Invalid persona. Choose 'richard' or 'sandra'." },
          { status: 400 }
        ))
      }

      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return handleCORS(NextResponse.json(
          { error: "Messages array is required." },
          { status: 400 }
        ))
      }

      const selectedPersona = PERSONAS[persona]
      const hostilityInstruction = currentHostility >= 85
  ? `\n\nCURRENT HOSTILITY: EXTREME (${currentHostility}%). Be maximally aggressive. Cut them off. Threaten to end the call immediately. Show visible frustration.`
  : currentHostility >= 70
  ? `\n\nCURRENT HOSTILITY: HIGH (${currentHostility}%). Be very curt and challenging. Push back hard on everything. Show clear impatience.`
  : currentHostility >= 55
  ? `\n\nCURRENT HOSTILITY: MEDIUM (${currentHostility}%). Be professional but skeptical. Challenge weak points firmly.`
  : `\n\nCURRENT HOSTILITY: LOW (${currentHostility}%). Be evaluating but not yet aggressive. Professional tone.`

const dynamicSystemPrompt = selectedPersona.systemPrompt + hostilityInstruction
      try {
        // Verify API key exists
        if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
          console.error('[NEGOTIATE] GOOGLE_GENERATIVE_AI_API_KEY is not set')
          return handleCORS(NextResponse.json({
            ...FALLBACK_RESPONSE
          }))
        }

        console.log('[NEGOTIATE] Starting negotiation request...')
        console.log('[NEGOTIATE] Persona:', persona)
        console.log('[NEGOTIATE] Messages count:', messages.length)
        console.log('[NEGOTIATE] API Key present:', !!process.env.GOOGLE_GENERATIVE_AI_API_KEY)
        console.log('[NEGOTIATE] Model: gemini-2.5-flash')

        // Validate schema before calling API
        try {
          NegotiationResponseSchema.parse({
            message: "test",
            deal_health_score: 50,
            score_reason: "test"
          })
          console.log('[NEGOTIATE] Schema validation passed')
        } catch (schemaError) {
          console.error('[NEGOTIATE] Schema validation failed:', schemaError)
          return handleCORS(NextResponse.json({
            ...FALLBACK_RESPONSE
          }))
        }

        const google = createGoogleGenerativeAI({
          apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
        })

        console.log('[NEGOTIATE] Calling generateObject with gemini-2.5-flash...')

        // Using generateObject instead of streamObject for debugging
const result = await generateObject({
  model: google('gemini-2.5-flash'),
  schema: NegotiationResponseSchema,
  system: dynamicSystemPrompt,
  messages: messages.map(m => ({
    role: m.role,
    content: m.content
  })),
})

        console.log('[NEGOTIATE] generateObject succeeded')
        console.log('[NEGOTIATE] Response:', JSON.stringify(result.object))

        // Return the response directly (not streaming)
        const nextHostilityData = calculateNextHostility(
  currentHostility,
  result.object.deal_health_score || 50
)

return handleCORS(NextResponse.json({
  ...result.object,
  currentHostility: nextHostilityData.hostility,
  hostilityLabel: nextHostilityData.hostilityLabel
}))

      } catch (apiError) {
        // Detailed error logging
        console.error('[NEGOTIATE] API Error occurred')
        console.error('[NEGOTIATE] Error name:', apiError.name)
        console.error('[NEGOTIATE] Error message:', apiError.message)
        console.error('[NEGOTIATE] Error cause:', apiError.cause)
        console.error('[NEGOTIATE] Error stack:', apiError.stack)
        
        // Try to extract more details
        let errorDetails = {
          name: apiError.name || 'UnknownError',
          message: apiError.message || 'No error message',
          timestamp: new Date().toISOString()
        }

        if (apiError.cause) {
          errorDetails.cause = String(apiError.cause)
        }

        if (apiError.data) {
          errorDetails.data = apiError.data
        }

        if (apiError.responseBody) {
          errorDetails.responseBody = apiError.responseBody
        }

        console.error('[NEGOTIATE] Full error details:', JSON.stringify(errorDetails, null, 2))

        return handleCORS(NextResponse.json({
          ...FALLBACK_RESPONSE
        }))
      }
    }

    // Scorecard endpoint - POST /api/scorecard
    // Same Sprint 27 audit gap as /api/negotiate above, same fix, same
    // caller (app/simulate/page.js, legacy) and same reasoning for why
    // requiring sign-in here is correct rather than something to work around.
    if (route === '/scorecard' && method === 'POST') {
      const authedEmail = await getAuthedEmail()
      if (!authedEmail) {
        return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
      }
      // Rate limit — Gemini scoring call
      const rlDb2 = await getDb()
      const rlBlock2 = await enforceRateLimit(request, rlDb2, authedEmail, 'evaluate')
      if (rlBlock2) return handleCORS(rlBlock2)

      const body = sanitizeObject(await request.json())
      const { persona, messages } = body

      if (!persona || !PERSONAS[persona]) {
        return handleCORS(NextResponse.json(
          { error: "Invalid persona." },
          { status: 400 }
        ))
      }

      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return handleCORS(NextResponse.json(
          { error: "Messages array is required for scoring." },
          { status: 400 }
        ))
      }

      const selectedPersona = PERSONAS[persona]
      
      // Format the conversation transcript
      const transcript = messages.map(m => 
        `${m.role === 'user' ? 'Sales Rep' : selectedPersona.name}: ${m.content}`
      ).join('\n\n')

      const scoringPrompt = `You are a senior B2B sales coach. Review this negotiation transcript and provide a detailed performance evaluation.

NEGOTIATION CONTEXT:
- Persona: ${selectedPersona.name}, ${selectedPersona.title} at ${selectedPersona.company}
- Deal Value: $50,000 SaaS Contract
- Known Tactics: ${selectedPersona.name === 'Richard' ? 'Threatens vendor consolidation, demands Net-90 terms, pushes for 20% discount' : 'Claims zero implementation capacity, demands SOC 2 Type II, requires native SAML/SSO'}

TRANSCRIPT:
${transcript}

Evaluate the sales rep's performance and return JSON with:
- final_score: A number from 1-100 based on overall negotiation skill
- verdict: One sentence starting with "Passed", "Needs Work", or "Failed" explaining the outcome
- strengths: Exactly 2 bullet points highlighting what the rep did well
- improvements: Exactly 2 bullet points for areas to improve
- biggest_mistake: One sentence describing their most critical error (or "No major mistakes" if they performed well)`

      try {
        // Verify API key exists
        if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
          console.error('[SCORECARD] GOOGLE_GENERATIVE_AI_API_KEY is not set')
          return handleCORS(NextResponse.json({
            final_score: 50,
            verdict: "Unable to generate scorecard - API key not configured.",
            strengths: ["Participated in the negotiation", "Showed initiative"],
            improvements: ["Try again for a full evaluation", "Ensure stable connection"],
            biggest_mistake: "Scorecard generation failed - API configuration error"
          }))
        }

        console.log('[SCORECARD] Starting scorecard generation...')

        const google = createGoogleGenerativeAI({
          apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
        })

        console.log('[SCORECARD] Calling generateObject with gemini-2.5-flash...')

        // Using generateObject instead of streamObject for debugging
        const result = await generateObject({
          model: google('gemini-2.5-flash'),
          schema: ScorecardResponseSchema,
          prompt: scoringPrompt,
        })

        console.log('[SCORECARD] generateObject succeeded')
        console.log('[SCORECARD] Response:', JSON.stringify(result.object))

        return handleCORS(NextResponse.json(result.object))

      } catch (apiError) {
        console.error('[SCORECARD] API Error occurred')
        console.error('[SCORECARD] Error name:', apiError.name)
        console.error('[SCORECARD] Error message:', apiError.message)
        console.error('[SCORECARD] Error cause:', apiError.cause)

        return handleCORS(NextResponse.json({
          final_score: 50,
          verdict: "Unable to generate scorecard due to an error.",
          strengths: ["Participated in the negotiation", "Showed initiative"],
          improvements: ["Try again for a full evaluation", "Ensure stable connection"],
          biggest_mistake: "Scorecard generation failed"
        }))
      }
    }

    // Get personas endpoint - GET /api/personas
    if (route === '/personas' && method === 'GET') {
      const personas = Object.entries(PERSONAS).map(([key, value]) => ({
        id: key,
        name: value.name,
        title: value.title,
        company: value.company,
        difficulty: value.difficulty
      }))
      const res = NextResponse.json(personas)
      // Static data — cache aggressively at CDN, revalidate in background
      res.headers.set('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400')
      return handleCORS(res)
    }

    // ============================================
    // COOKIE-BASED SESSION MANAGEMENT (No Database Required)
    // ============================================

    // Register user email - POST /api/register
    if (route === '/register' && method === 'POST') {
      try {
        const body = sanitizeObject(await request.json())
        const { email, consent } = body

        // Validate email format
        if (!email || !email.includes('@') || !email.includes('.')) {
          return handleCORS(NextResponse.json(
            { error: "Valid email is required." },
            { status: 400 }
          ))
        }

        if (!consent) {
          return handleCORS(NextResponse.json(
            { error: "Privacy consent is required." },
            { status: 400 }
          ))
        }

        // Generate session token
        const sessionToken = uuidv4()
        const userId = uuidv4()
        
        // Create response with user data
        const response = NextResponse.json({
          id: userId,
          email: email.toLowerCase(),
          sessionsUsed: 0,
          maxFreeSessions: 3,
          sessionToken: sessionToken,
          createdAt: new Date().toISOString()
        })

        // Set cookie with session data (expires in 30 days)
        response.cookies.set('repready_session', JSON.stringify({
          id: userId,
          email: email.toLowerCase(),
          sessionsUsed: 0,
          sessionToken: sessionToken
        }), {
          httpOnly: false,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: 60 * 60 * 24 * 30 // 30 days
        })

        return handleCORS(response)
      } catch (error) {
        console.error('Register error:', error)
        return handleCORS(NextResponse.json(
          { error: "Registration failed. Please try again." },
          { status: 500 }
        ))
      }
    }

    // Get user by email - GET /api/user?email=xxx
    if (route === '/user' && method === 'GET') {
      try {
        const url = new URL(request.url)
        const email = sanitize(url.searchParams.get('email'))

        if (!email) {
          return handleCORS(NextResponse.json(
            { error: "Email parameter required." },
            { status: 400 }
          ))
        }

        // Try to get session from cookie
        const sessionCookie = request.cookies.get('repready_session')
        
        if (sessionCookie) {
          try {
            const sessionData = JSON.parse(sessionCookie.value)
            if (sessionData.email === email.toLowerCase()) {
              return handleCORS(NextResponse.json({
                id: sessionData.id,
                email: sessionData.email,
                sessionsUsed: sessionData.sessionsUsed || 0,
                maxFreeSessions: 3
              }))
            }
          } catch (e) {
            // Invalid cookie, continue
          }
        }

        // User not found in cookies - return default
        return handleCORS(NextResponse.json({
          id: uuidv4(),
          email: email.toLowerCase(),
          sessionsUsed: 0,
          maxFreeSessions: 3
        }))
      } catch (error) {
        console.error('Get user error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to get user data." },
          { status: 500 }
        ))
      }
    }

    // Increment session count - POST /api/user/session
    if (route === '/user/session' && method === 'POST') {
      try {
        const body = sanitizeObject(await request.json())
        const { email, currentSessionsUsed } = body

        if (!email) {
          return handleCORS(NextResponse.json(
            { error: "Email is required." },
            { status: 400 }
          ))
        }

        // Get current count from request body or default to 0
        const newSessionsUsed = (currentSessionsUsed || 0) + 1

        const response = NextResponse.json({
          sessionsUsed: newSessionsUsed,
          maxFreeSessions: 3,
          limitReached: newSessionsUsed >= 3
        })

        // Update cookie with new session count
        const sessionCookie = request.cookies.get('repready_session')
        let sessionData = {
          id: uuidv4(),
          email: email.toLowerCase(),
          sessionsUsed: newSessionsUsed,
          sessionToken: uuidv4()
        }

        if (sessionCookie) {
          try {
            const existingData = JSON.parse(sessionCookie.value)
            sessionData = {
              ...existingData,
              sessionsUsed: newSessionsUsed
            }
          } catch (e) {
            // Use default sessionData
          }
        }

        response.cookies.set('repready_session', JSON.stringify(sessionData), {
          httpOnly: false,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: 60 * 60 * 24 * 30 // 30 days
        })

        return handleCORS(response)
      } catch (error) {
        console.error('Session increment error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to update session count." },
          { status: 500 }
        ))
      }
    }

    // Request team access - POST /api/request-access
    if (route === '/request-access' && method === 'POST') {
      try {
        // Rate limit by IP — unauthenticated endpoint
        const rlDb5 = await getDb()
        const rlBlock5 = await enforceRateLimit(request, rlDb5, getCallerIp(request), 'auth')
        if (rlBlock5) return handleCORS(rlBlock5)

        const body = sanitizeObject(await request.json())
        const { email, company, teamSize, message } = body

        // Log the request (in production, you might want to send this to an email service)
        console.log('Team access request:', { email, company, teamSize, message })

        return handleCORS(NextResponse.json({ 
          success: true, 
          id: uuidv4(),
          message: "Your request has been received. We'll contact you within 24 hours."
        }))
      } catch (error) {
        console.error('Request access error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to submit request." },
          { status: 500 }
        ))
      }
    }

    // Save session - POST /api/sessions
    //
    // Score-forgery guard (Sprint 27 audit, Known Issue 0b): previously stored
    // body.finalScore/dimensions/procurementScore/enablementScore verbatim, so
    // anyone who could see the request shape — trivial, it's client JS — could POST
    // a fabricated "Elite, 100/100" session for any rep's email and poison their
    // stats, the org dashboard, and the leaderboard. A forged score has to survive
    // an independent Gemini re-scoring of a transcript that actually supports it —
    // a much higher bar than editing a JSON body.
    //
    // Identity guard (Sprint 49, closes Known Issue 5a): fabricating a score was
    // the first half of this hole — fabricating *identity* (whose session this is,
    // which org it belongs to) was the still-open second half. This endpoint now
    // requires Clerk auth and derives userEmail/orgId server-side, exactly like
    // /api/boardroom (Sprint 48). Neither field is read from the request body at
    // all anymore, not just validated-and-ignored.
    //
    // transcript is required specifically so the score guard can't be bypassed by
    // simply omitting it. NOTE: this already broke session-saving from
    // app/simulate/page.js (Sprint 27), which never sent a transcript field to
    // this endpoint. /simulate is documented as an old page not part of the user
    // journey ("do not touch" — REPREADY_CONTEXT.md), so this remains an accepted,
    // explicitly-flagged side effect, not an oversight — see Sprint 49's log entry
    // for how this task's new auth check interacts with that pre-existing gap.
    if (route === '/sessions' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        // Rate limit — session save triggers Gemini scoring
        const rlDb3 = await getDb()
        const rlBlock3 = await enforceRateLimit(request, rlDb3, authedUser.userId, 'evaluate')
        if (rlBlock3) return handleCORS(rlBlock3)

        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const body = sanitizeObject(await request.json())
        const vErr = validateBody(body, apiSchemas.sessions)
        if (vErr) return handleCORS(NextResponse.json({ error: vErr }, { status: 400 }))

        // Keep the exact transcript string for canonical provenance. Trimming is
        // only an emptiness check; hashTranscript() intentionally treats whitespace
        // as meaningful because PR1 binds an evaluation to the exact scored text.
        const rawTranscript = typeof body.transcript === 'string' ? body.transcript : ''
        const transcript = rawTranscript.trim()
        if (!transcript) {
          return handleCORS(NextResponse.json(
            { error: "transcript required to verify score" }, { status: 400 }
          ))
        }

        const hasScoreResultId = Object.prototype.hasOwnProperty.call(body, 'scoreResultId')

        if (hasScoreResultId) {
          // Presence of scoreResultId selects the canonical path. PR4 consumes
          // the scoreResult and creates its session in one Mongo transaction so
          // neither side can commit without the other.
          if (typeof body.scoreResultId !== 'string' || !uuidValidate(body.scoreResultId)) {
            console.warn('Rejected canonical session save — malformed scoreResultId', {
              userEmail: authedUser.email
            })
            return handleCORS(NextResponse.json(
              { error: "Invalid score result." }, { status: 400 }
            ))
          }

          const db = await getDb()
          const transactionSession = cachedClient.startSession()
          let canonicalSession = null
          let canonicalCreatedNew = false

          try {
            await transactionSession.withTransaction(async () => {
              const scoreResults = db.collection('scoreResults')
              const sessions = db.collection('sessions')
              const scoreResult = await scoreResults.findOne(
                { id: body.scoreResultId },
                { session: transactionSession }
              )

              let canonicalRejectReason = null
              if (!scoreResult) canonicalRejectReason = 'not_found'
              else if (scoreResult.source !== EVALUATION_SOURCE_PRACTICE) canonicalRejectReason = 'source_mismatch'
              else if (scoreResult.userEmail !== authedUser.email) canonicalRejectReason = 'user_mismatch'
              else if (scoreResult.orgId !== orgId) canonicalRejectReason = 'org_mismatch'
              else if (scoreResult.persona !== body.persona) canonicalRejectReason = 'persona_mismatch'
              else if (hashTranscript(rawTranscript) !== scoreResult.transcriptHash) canonicalRejectReason = 'transcript_hash_mismatch'

              if (canonicalRejectReason) {
                const invalidScoreResultError = new Error('Invalid score result')
                invalidScoreResultError.code = 'INVALID_SCORE_RESULT'
                invalidScoreResultError.reason = canonicalRejectReason
                throw invalidScoreResultError
              }

              // Idempotent retry: a committed canonical save can be returned as-is.
              // A consumed scoreResult without its matching session is inconsistent
              // and must fail closed rather than create a second historical claim.
              if (scoreResult.status === 'consumed') {
                const existingSession = await sessions.findOne(
                  {
                    scoreResultId: scoreResult.id,
                    userEmail: authedUser.email,
                    orgId,
                    persona: body.persona
                  },
                  { session: transactionSession }
                )
                if (!existingSession) {
                  const invalidScoreResultError = new Error('Consumed score result has no matching session')
                  invalidScoreResultError.code = 'INVALID_SCORE_RESULT'
                  invalidScoreResultError.reason = 'consumed_without_session'
                  throw invalidScoreResultError
                }
                const tid = resolveTenantId('sessions', existingSession)
                if (tid) await decryptDoc(existingSession, 'sessions', tid, getDb)
                canonicalSession = existingSession
                console.info('Canonical session save idempotent retry', {
                  userEmail: authedUser.email,
                  scoreResultId: scoreResult.id
                })
                return
              }

              if (scoreResult.status !== 'ready') {
                const invalidScoreResultError = new Error('Score result is not ready')
                invalidScoreResultError.code = 'INVALID_SCORE_RESULT'
                invalidScoreResultError.reason = 'status_not_ready'
                throw invalidScoreResultError
              }

              const consumedAt = new Date().toISOString()
              const session = {
                id: uuidv4(),
                userEmail: authedUser.email,
                orgId,
                workspaceId: authedUser.workspaceId,
                persona: body.persona || '',
                finalScore: scoreResult.finalScore,
                verdict: body.scorecard?.verdict || body.verdict || '',
                mode: body.mode || 'text',
                hostilityReached: body.hostilityReached || null,
                nextHostility: body.nextHostility || null,
                qualificationStatus: body.qualificationStatus || null,
                grade: scoreResult.grade,
                procurementScore: scoreResult.procurementScore,
                enablementScore: scoreResult.enablementScore,
                dimensions: scoreResult.dimensions,
                scoreResultId: scoreResult.id,
                scoringVersion: scoreResult.scoringVersion || SCORING_VERSION,
                modelId: scoreResult.modelId || SCORING_MODEL_ID,
                criteriaFingerprint: scoreResult.criteriaFingerprint || null,
                consentGiven: body.consentGiven ?? null,
                consentTimestamp: body.consentTimestamp ?? null,
                crmDealId: body.crmDealId || null,
                crmDealName: body.crmDealName || null,
                createdAt: consumedAt
              }

              await dbMutate('sessions', 'insertOne', session, null, { session: transactionSession })
              const consumeResult = await dbMutate('scoreResults', 'updateOne',
                { id: scoreResult.id, status: 'ready' },
                { $set: { status: 'consumed', consumedAt } },
                { session: transactionSession }
              )
              if (consumeResult.modifiedCount !== 1) {
                throw new Error('Canonical scoreResult consumption lost atomic claim')
              }

              canonicalSession = session
              canonicalCreatedNew = true
            })

            console.info('Canonical session save committed', {
              userEmail: authedUser.email,
              scoreResultId: body.scoreResultId,
              sessionId: canonicalSession?.id
            })
            // Post-commit notification only for a newly created session (not an
            // idempotent retry). Cannot throw; adds at most ~3s.
            if (canonicalCreatedNew) {
              await notifyIntegrations(authedUser.workspaceId, canonicalSession)
              // Check for score.below_threshold and assignment.completed events.
              emitSessionDerivedEvents(authedUser.workspaceId, canonicalSession, orgId).catch(() => {})
            }
            return handleCORS(NextResponse.json(canonicalSession))
          } catch (canonicalSaveError) {
            if (canonicalSaveError.code === 'INVALID_SCORE_RESULT') {
              console.warn('Rejected canonical session save', {
                userEmail: authedUser.email,
                reason: canonicalSaveError.reason
              })
              return handleCORS(NextResponse.json(
                { error: "Invalid score result." }, { status: 400 }
              ))
            }

            // Canonical claims fail closed on infrastructure/transaction errors.
            // The legacy path is intentionally not used as a fallback.
            console.error('Canonical session transaction failed:', canonicalSaveError)
            return handleCORS(NextResponse.json(
              { error: "Failed to save session." }, { status: 500 }
            ))
          } finally {
            await transactionSession.endSession()
          }
        } else {
          // Legacy compatibility path: unchanged score-forgery guard for coach
          // fallback and clients that do not yet carry a canonical scoreResultId.
          const claimedScore = Number(body.finalScore) || 0
          const SCORE_TOLERANCE = 20 // headroom for LLM run-to-run variance and the coach-fallback path's different scoring methodology
          try {
            // orgId here is the authenticated user's own — server-derived above, not
            // client-supplied — so this also closes a second-order forgery angle:
            // a caller can no longer pick a more lenient org's custom criteria to
            // make a fabricated score easier to sneak past this check.
            const verified = await scoreTranscript(transcript, body.persona, orgId)
            if (claimedScore > verified.weightedScore + SCORE_TOLERANCE) {
              console.warn('Rejected session save — claimed score exceeds what the transcript supports', {
                userEmail: authedUser.email, persona: body.persona, claimedScore, verifiedScore: verified.weightedScore
              })
              return handleCORS(NextResponse.json(
                { error: "Score does not match transcript." }, { status: 400 }
              ))
            }
          } catch (verifyError) {
            // Fail OPEN on infra errors (Gemini down/timeout) — an outage in this
            // verification call shouldn't cost a legitimate rep their real session.
            // This does mean the forgery guard is soft during a Gemini outage; a
            // known, accepted trade-off, not an oversight.
            console.error('Score verification call failed, saving unverified:', verifyError)
          }
        }

   const session = {
  id: uuidv4(),
  userEmail: authedUser.email,
  orgId,
  workspaceId: authedUser.workspaceId,
  persona: body.persona || '',
  finalScore: body.finalScore || 0,
  verdict: body.scorecard?.verdict || body.verdict || '',
  mode: body.mode || 'text',
  hostilityReached: body.hostilityReached || null,
  nextHostility: body.nextHostility || null,
  qualificationStatus: body.qualificationStatus || null,
  grade: body.grade || null,
  procurementScore: body.procurementScore || null,
  enablementScore: body.enablementScore || null,
  dimensions: body.dimensions || null,
  consentGiven: body.consentGiven ?? null,
  consentTimestamp: body.consentTimestamp ?? null,
  crmDealId: body.crmDealId || null,
  crmDealName: body.crmDealName || null,
  createdAt: new Date().toISOString()
}
        await dbMutate('sessions', 'insertOne', session)
        await notifyIntegrations(authedUser.workspaceId, session)
        // Check for score.below_threshold and assignment.completed events.
        emitSessionDerivedEvents(authedUser.workspaceId, session, orgId).catch(() => {})
        return handleCORS(NextResponse.json(session))
      } catch (error) {
        console.error('Save session error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to save session." },
          { status: 500 }
        ))
      }
    }

    // Get sessions by the authenticated user - GET /api/sessions
    // (a legacy ?email= param may still be present on the request but is ignored — the
    // authenticated Clerk session is the only source of identity here)
    if (route === '/sessions' && method === 'GET') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const sessions = await dbQuery('sessions', { userEmail: authedEmail }, {
          sort: { createdAt: -1 }, limit: 50, timeoutMs: DEFAULT_QUERY_TIMEOUT_MS,
          skipScopeCheck: true, label: 'sessions.myList',
        })
        return handleCORS(NextResponse.json(sessions))
      } catch (error) {
        console.error('Get sessions error:', error)
        return handleCORS(NextResponse.json([]))
      }
    }

    // Delete the authenticated user's own sessions - DELETE /api/sessions
    // Previously took an unauthenticated ?email= query param — anyone who knew or
    // guessed an email could wipe that rep's entire session history (Known Issue
    // 5a). Now scoped to the caller's own authenticated email only, matching the
    // auth pattern already used by GET /sessions, /dashboard, /benchmark, and
    // /rep-memory — any ?email= on the request is ignored. Deliberately did not
    // add a manager-can-delete-org-sessions path: that's a materially bigger blast
    // radius (bulk-deleting other people's data) that deserves its own product
    // decision, not a default assumed while closing an auth hole.
    if (route === '/sessions' && method === 'DELETE') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        // skipScopeCheck: user self-deletion by Clerk-verified email — no orgId available.
        // userEmail was removed from ID_ONLY_BYPASS.sessions (Sprint 106 pre-encryption).
        await dbMutate('sessions', 'deleteMany', { userEmail: authedEmail }, null, { skipScopeCheck: true })
        return handleCORS(NextResponse.json({ success: true }))
      } catch (error) {
        return handleCORS(NextResponse.json(
          { error: "Failed to delete sessions." }, { status: 500 }
        ))
      }
    }

    // ── DPDP / Data-protection endpoints ────────────────────────────────────
    // Right-to-deletion: DELETE /api/my-data
    // Deletes ALL personal data for the authenticated user across every collection.
    // Audit log entries are anonymized (actor → "[deleted]") rather than deleted
    // so the org's compliance trail stays intact. Admin references (updatedBy etc.)
    // in org-level docs are also anonymized.
    if (route === '/my-data' && method === 'DELETE') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        }

        // Rate-limit: 1 deletion per hour per user (prevent accidental double-taps)
        const db = await getDb()
        const rl = await checkRateLimit(db, {
          key: authedEmail, endpoint: 'delete-my-data',
          limit: 1, windowSeconds: 3600,
        })
        if (!rl.allowed) {
          return handleCORS(NextResponse.json(
            { error: 'Rate limited — deletion already processed recently. Try again later.' },
            { status: 429 }
          ))
        }

        const summary = await deleteUserData(db, authedEmail)

        // Log the deletion event itself (with anonymized actor since we just wiped)
        // skipScopeCheck: system audit log after user data deletion — orgId already wiped
        await dbMutate('auditLogs', 'insertOne', {
          action: 'user_data_deleted',
          actor: '[self-deleted]',
          email: '[deleted]',
          summary,
          ts: new Date().toISOString(),
        }, null, { skipScopeCheck: true })

        return handleCORS(NextResponse.json({ ok: true, summary }))
      } catch (error) {
        console.error('Delete user data error:', error)
        return handleCORS(NextResponse.json(
          { error: 'Failed to delete user data.' }, { status: 500 }
        ))
      }
    }

    // Data export / portability: GET /api/my-data
    // Returns a JSON dump of all the authenticated user's personal data.
    if (route === '/my-data' && method === 'GET') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        }

        // Rate-limit: 5 exports per hour per user
        const db = await getDb()
        const rl = await checkRateLimit(db, {
          key: authedEmail, endpoint: 'export-my-data',
          limit: 5, windowSeconds: 3600,
        })
        if (!rl.allowed) {
          return handleCORS(NextResponse.json(
            { error: 'Rate limited — too many export requests. Try again later.' },
            { status: 429 }
          ))
        }

        const exportData = await exportUserData(db, authedEmail)
        return handleCORS(NextResponse.json(exportData))
      } catch (error) {
        console.error('Export user data error:', error)
        return handleCORS(NextResponse.json(
          { error: 'Failed to export user data.' }, { status: 500 }
        ))
      }
    }

    // Migration status: GET /api/migrations (manager-only)
    if (route === '/migrations' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser || authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: 'Unauthorized — manager role required' }, { status: 403 }))
        }
        const db = await getDb()
        const status = await getMigrationStatus(db)
        return handleCORS(NextResponse.json(status))
      } catch (error) {
        console.error('Migration status error:', error)
        return handleCORS(NextResponse.json({ error: 'Failed to get migration status' }, { status: 500 }))
      }
    }

    // Manager dashboard - GET /api/dashboard
    // orgId is always derived from the authenticated user's own email domain — a
    // client-supplied ?orgId= is ignored so no one can view another org's data by
    // guessing a domain. Role gating: managers see the full org aggregate; reps
    // (the default for everyone until manually promoted in Clerk) see only their
    // own sessions. No one currently has role: 'manager' set, so this is a real
    // behavior change from before — anyone who was relying on seeing the org-wide
    // view will need role: 'manager' added to their Clerk publicMetadata.
    if (route === '/dashboard' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))
        const db = await getDb()
        const sessionQuery = authedUser.role === 'manager'
          ? { orgId: orgId }
          : { orgId: orgId, userEmail: authedUser.email }
        const sessions = await db.collection('sessions')
          .find(sessionQuery)
          .sort({ createdAt: -1 })
          .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()

        // Sourced from the org's actual criteria config (or DEFAULT_CRITERIA if
        // never customized) rather than a hardcoded list, so this always
        // aggregates against whatever dimensions this org is currently scoring
        // on. A session scored under a prior/renamed criterion simply stops
        // contributing to that key once the org's active list moves on — no
        // retroactive relabeling of historical data (same as this codebase's
        // existing pre-Sprint-15 orgId:null historical-data gap).
        const criteria = await getCriteriaForOrg(orgId)
        const DIMENSION_KEYS = criteria.map(c => c.key)

        const reps = groupRepsFromSessions(sessions)
        const qualifiedReps = reps.filter(r => r.bestQualificationStatus === 'Qualified' || r.bestQualificationStatus === 'Elite').length
        const eliteReps = reps.filter(r => r.bestQualificationStatus === 'Elite').length

        const totalSessions = sessions.length
        const scoreSum = sessions.reduce((sum, s) => sum + (s.finalScore || 0), 0)
        const avgScore = totalSessions > 0 ? Math.round(scoreSum / totalSessions) : 0

        const dimensionSums = {}
        const dimensionCounts = {}
        for (const key of DIMENSION_KEYS) { dimensionSums[key] = 0; dimensionCounts[key] = 0 }
        for (const s of sessions) {
          if (s.dimensions && typeof s.dimensions === 'object') {
            for (const key of DIMENSION_KEYS) {
              if (typeof s.dimensions[key] === 'number') {
                dimensionSums[key] += s.dimensions[key]
                dimensionCounts[key]++
              }
            }
          }
        }

        let dimensionAverages = null
        let weakestDimension = null
        if (DIMENSION_KEYS.some(key => dimensionCounts[key] > 0)) {
          dimensionAverages = {}
          for (const key of DIMENSION_KEYS) {
            dimensionAverages[key] = dimensionCounts[key] > 0 ? Math.round(dimensionSums[key] / dimensionCounts[key]) : null
          }
          let minVal = Infinity
          for (const key of DIMENSION_KEYS) {
            if (dimensionAverages[key] != null && dimensionAverages[key] < minVal) {
              minVal = dimensionAverages[key]
              weakestDimension = key
            }
          }
        }

        // Ramp time stats — how many days from first session to Qualified
        const rampedReps = reps.filter(r => r.rampDays != null)
        const avgRampDays = rampedReps.length > 0
          ? Math.round(rampedReps.reduce((sum, r) => sum + r.rampDays, 0) / rampedReps.length)
          : null
        const fastestRamp = rampedReps.length > 0
          ? Math.min(...rampedReps.map(r => r.rampDays))
          : null
        const rampingReps = reps.filter(r => r.rampDays == null).length

        return handleCORS(NextResponse.json({
          orgId,
          totalSessions,
          avgScore,
          totalReps: reps.length,
          qualifiedReps,
          eliteReps,
          dimensionAverages,
          weakestDimension,
          criteria,
          rampStats: {
            avgRampDays,
            fastestRamp,
            rampedCount: rampedReps.length,
            rampingCount: rampingReps
          },
          reps,
          recentSessions: sessions.slice(0, 10).map(s => ({
            userEmail: s.userEmail,
            persona: s.persona,
            finalScore: s.finalScore,
            mode: s.mode,
            createdAt: s.createdAt,
            hostilityReached: s.hostilityReached || null,
            qualificationStatus: s.qualificationStatus || null
          }))
        }))
      } catch (error) {
        console.error('Dashboard error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load dashboard." }, { status: 500 }
        ))
      }
    }

    // List reps for the self-serve admin panel - GET /api/admin/reps
    // Manager-only. Replaces the founder manually hand-editing Clerk metadata to
    // promote/demote reps — see POST /api/admin/reps below for the write side.
    // Reuses groupRepsFromSessions() (shared with GET /api/dashboard above) rather
    // than re-deriving the org's rep list a second way.
    if (route === '/admin/reps' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminRead')
        if (rlRes) return handleCORS(rlRes)
        const sessions = await dbQuery('sessions', { orgId }, {
          sort: { createdAt: -1 }, limit: 20000, timeoutMs: HEAVY_QUERY_TIMEOUT_MS,
          label: 'sessions.listAll',
        })
        const reps = groupRepsFromSessions(sessions)

        // Batch-resolve each rep's current role from Clerk (publicMetadata is the
        // only source of truth for role — a session document doesn't carry role at
        // all, so this always requires a live Clerk lookup regardless of how
        // trustworthy sessions.userEmail is as an identity; see POST /api/sessions,
        // Sprint 49, for that separate guarantee). limit must be passed explicitly:
        // Clerk's list endpoints default to 10 and would otherwise silently
        // truncate roles for orgs with more than 10 reps.
        const client = await clerkClient()
        const { data: clerkUsers } = reps.length
          ? await client.users.getUserList({
              emailAddress: reps.map(r => r.userEmail),
              limit: Math.max(reps.length, 1)
            })
          : { data: [] }
        const roleByEmail = new Map()
        for (const cu of clerkUsers) {
          const email = cu.primaryEmailAddress?.emailAddress || cu.emailAddresses?.[0]?.emailAddress
          if (!email) continue
          // Same role definition as getAuthedUser() above — keep these in sync.
          const role = cu.publicMetadata?.role === 'manager' ? 'manager' : 'rep'
          roleByEmail.set(email.toLowerCase(), { clerkUserId: cu.id, role })
        }

        const repsWithRole = reps.map(r => {
          const match = roleByEmail.get(r.userEmail.toLowerCase())
          return {
            ...r,
            clerkUserId: match?.clerkUserId ?? null,
            // null (not 'rep') means "no matching Clerk account found" — the UI
            // must treat this as unresolved/disabled, not silently default it.
            role: match?.role ?? null
          }
        })

        return handleCORS(NextResponse.json({ orgId, reps: repsWithRole }))
      } catch (error) {
        console.error('Admin reps GET error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load reps." }, { status: 500 }
        ))
      }
    }

    // Promote/demote a rep - POST /api/admin/reps
    // Body: { targetEmail, newRole: 'rep' | 'manager' }. Manager-only, and only
    // within the caller's own org. Writes only the `role` key via Clerk's
    // updateUserMetadata, which PATCH-merges publicMetadata at the top level (does
    // not touch planTier/selectedPersonas) — confirmed against the installed
    // @clerk/backend SDK source, not assumed. This is the only place in the app
    // that sets role: 'manager' on anyone; getAuthedUser()'s read side (defaults
    // to 'rep' when unset) is untouched, so nothing changes for existing users
    // until a manager explicitly acts here.
    //
    // Known, accepted risk: orgId is email.split('@')[1] everywhere in this app,
    // with no allowlist of real business domains. A manager whose account is on a
    // shared consumer domain (e.g. gmail.com) could promote/demote another
    // same-domain user who happens to have a session — this endpoint only extends
    // an exposure the rest of the app (e.g. /api/dashboard) already has as
    // view-only. Explicit decision: ship as-is rather than invent new scope (a
    // domain blocklist, or real org modeling) that wasn't asked for.
    if (route === '/admin/reps' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        { const rlDb = await getDb(); const rlRes = await enforceRateLimit(request, rlDb, authedUser.email, 'adminWrite'); if (rlRes) return handleCORS(rlRes) }

        const body = sanitizeObject(await request.json())
        const targetEmail = typeof body.targetEmail === 'string' ? body.targetEmail.trim() : ''
        const newRole = body.newRole
        if (!targetEmail || (newRole !== 'rep' && newRole !== 'manager')) {
          return handleCORS(NextResponse.json(
            { error: "targetEmail and newRole ('rep' or 'manager') are required." }, { status: 400 }
          ))
        }

        if (targetEmail.toLowerCase() === authedUser.email.toLowerCase()) {
          return handleCORS(NextResponse.json(
            { error: "You cannot change your own role." }, { status: 403 }
          ))
        }

        // Domain check on the raw submitted string, before any Clerk call — cheap
        // reject, and means a wrong-org probe gets an identical 403 whether or not
        // the target email even exists (only a same-domain, nonexistent email ever
        // reaches the 404 branch below).
        const orgId = authedUser.orgId?.toLowerCase()
        const targetDomain = targetEmail.split('@')[1]?.toLowerCase()
        if (!orgId || !targetDomain || targetDomain !== orgId) {
          return handleCORS(NextResponse.json(
            { error: "Target user is not in your organization." }, { status: 403 }
          ))
        }

        const client = await clerkClient()
        const { data } = await client.users.getUserList({ emailAddress: [targetEmail] })
        if (!data.length) {
          return handleCORS(NextResponse.json({ error: "User not found." }, { status: 404 }))
        }
        const targetUser = data[0]

        const previousRole = targetUser.publicMetadata?.role || 'rep'
        await client.users.updateUserMetadata(targetUser.id, {
          publicMetadata: { role: newRole }
        })

        const db = await getDb()
        await insertAuditLog(null, 'rep.role_changed', {
          email: authedUser.email, orgId, ip: getCallerIp(request)
        }, { targetEmail, previousRole, newRole })

        return handleCORS(NextResponse.json({
          userEmail: targetEmail,
          clerkUserId: targetUser.id,
          role: newRole
        }))
      } catch (error) {
        console.error('Admin reps POST error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to update role." }, { status: 500 }
        ))
      }
    }

    // Auto-assignment: recommend next persona based on weakest skill - GET /api/recommendation
    // For any authenticated user. Computes per-dimension averages from the user's
    // recent sessions, identifies the weakest dimension, and maps it to the persona
    // whose scenario most intensely tests that skill.
    if (route === '/recommendation' && method === 'GET') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const orgId = deriveLegacyOrgId(authedEmail)
        const criteria = await getCriteriaForOrg(orgId)
        const DIMENSION_KEYS = criteria.map(c => c.key)

        // Fetch the user's most recent sessions (last 20 is enough for skill averaging)
        const sessions = await db.collection('sessions')
          .find({ userEmail: authedEmail })
          .sort({ createdAt: -1 })
          .limit(20)
          .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()

        if (sessions.length === 0) {
          return handleCORS(NextResponse.json({ recommendation: null, reason: 'no_sessions' }))
        }

        // Compute per-dimension averages
        const dimSums = {}
        const dimCounts = {}
        for (const key of DIMENSION_KEYS) { dimSums[key] = 0; dimCounts[key] = 0 }
        for (const s of sessions) {
          if (s.dimensions && typeof s.dimensions === 'object') {
            for (const key of DIMENSION_KEYS) {
              if (typeof s.dimensions[key] === 'number') {
                dimSums[key] += s.dimensions[key]
                dimCounts[key]++
              }
            }
          }
        }

        const dimAverages = {}
        for (const key of DIMENSION_KEYS) {
          dimAverages[key] = dimCounts[key] > 0 ? Math.round(dimSums[key] / dimCounts[key]) : null
        }

        // Find weakest dimension
        let weakestKey = null
        let weakestScore = Infinity
        for (const key of DIMENSION_KEYS) {
          if (dimAverages[key] != null && dimAverages[key] < weakestScore) {
            weakestScore = dimAverages[key]
            weakestKey = key
          }
        }

        if (!weakestKey) {
          return handleCORS(NextResponse.json({ recommendation: null, reason: 'no_scored_dimensions' }))
        }

        // Map weakest dimension → best persona to practice it.
        // Each persona's scenario is designed to pressure different skills:
        //   richard  → price defense, emotional resilience (CFO-mandated cost cuts, threats)
        //   sandra   → objection handling, SME knowledge (technical blockers, compliance)
        //   priya    → discovery quality, price defense (relationship-first, then grinds price)
        //   rakesh   → communication, discovery quality (no authority, defers decisions)
        const DIMENSION_TO_PERSONA = {
          priceDefense:        'richard',
          emotionalResilience: 'richard',
          objectionHandling:   'sandra',
          smeKnowledge:        'sandra',
          discoveryQuality:    'priya',
          communication:       'rakesh',
        }
        const recommendedPersona = DIMENSION_TO_PERSONA[weakestKey] || 'richard'

        // Find the criterion's display name
        const weakestCriterion = criteria.find(c => c.key === weakestKey)
        const weakestName = weakestCriterion ? weakestCriterion.name : weakestKey

        // Count how many times this user has practiced with the recommended persona
        const personaSessions = sessions.filter(s => s.persona === recommendedPersona).length

        return handleCORS(NextResponse.json({
          recommendation: {
            persona: recommendedPersona,
            reason: `weakest_skill`,
            weakestDimension: weakestKey,
            weakestDimensionName: weakestName,
            weakestScore,
            dimensionAverages: dimAverages,
            personaSessions,
          }
        }))
      } catch (error) {
        console.error('Recommendation error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to compute recommendation." }, { status: 500 }))
      }
    }

    // Read-only scoring criteria for the caller's own org - GET /api/criteria
    // Any authenticated user (rep or manager), not manager-only: this just
    // supplies the dimension labels my-stats/coach/dashboard need to render
    // whatever this org is currently scoring on. Editing stays manager-only
    // via /api/admin/criteria below.
    if (route === '/criteria' && method === 'GET') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const orgId = deriveLegacyOrgId(authedEmail)
        const criteria = await getCriteriaForOrg(orgId)
        return handleCORS(NextResponse.json({ orgId, criteria }))
      } catch (error) {
        console.error('Criteria GET error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to load criteria." }, { status: 500 }))
      }
    }

    // Manager-only scoring criteria settings - GET/POST/DELETE /api/admin/criteria
    // Same role-gate pattern as /api/admin/reps above: manager-only, scoped to
    // the caller's own org (orgId always server-derived from the authed
    // manager's email, never client-supplied).
    if (route === '/admin/criteria' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminRead')
        if (rlRes) return handleCORS(rlRes)
        const doc = await dbQuery('orgCriteria', { _id: orgId }, { one: true, label: 'admin.criteria.get' })
        const isDefault = !doc || !Array.isArray(doc.criteria) || !doc.criteria.length
        return handleCORS(NextResponse.json({
          orgId,
          criteria: isDefault ? DEFAULT_CRITERIA : doc.criteria,
          isDefault
        }))
      } catch (error) {
        console.error('Admin criteria GET error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to load criteria." }, { status: 500 }))
      }
    }

    // Body: { criteria: [{ name, description }] }. Server derives a slug `key`
    // from each `name` — never trusts a client-supplied key — and rejects
    // duplicate keys (e.g. two names that slugify the same way), empty
    // name/description, and lists over 10 criteria (keeps the Gemini prompt
    // and this settings UI sane). No `weight` field: every criterion is
    // scored identically for now (see DEFAULT_CRITERIA comment above).
    if (route === '/admin/criteria' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))
        { const rlDb = await getDb(); const rlRes = await enforceRateLimit(request, rlDb, authedUser.email, 'adminWrite'); if (rlRes) return handleCORS(rlRes) }

        const body = sanitizeObject(await request.json())
        const rawCriteria = Array.isArray(body.criteria) ? body.criteria : []
        if (!rawCriteria.length) {
          return handleCORS(NextResponse.json({ error: "At least one criterion is required." }, { status: 400 }))
        }
        if (rawCriteria.length > 10) {
          return handleCORS(NextResponse.json({ error: "A maximum of 10 criteria is supported." }, { status: 400 }))
        }

        const criteria = []
        const seenKeys = new Set()
        for (let i = 0; i < rawCriteria.length; i++) {
          const name = typeof rawCriteria[i].name === 'string' ? rawCriteria[i].name.trim() : ''
          const description = typeof rawCriteria[i].description === 'string' ? rawCriteria[i].description.trim() : ''
          if (!name || !description) {
            return handleCORS(NextResponse.json(
              { error: "Each criterion needs a name and a description." }, { status: 400 }
            ))
          }
          const key = slugifyKey(name, i)
          if (seenKeys.has(key)) {
            return handleCORS(NextResponse.json(
              { error: `Two criteria produced the same key ("${key}") — use more distinct names.` }, { status: 400 }
            ))
          }
          seenKeys.add(key)
          criteria.push({ key, name, description })
        }

        const previousDoc = await dbQuery('orgCriteria', { _id: orgId }, { one: true })
        // orgCriteria scope key is _id — filter { _id: orgId } satisfies it
        await dbMutate('orgCriteria', 'updateOne',
          { _id: orgId },
          { $set: { criteria, updatedAt: new Date().toISOString(), updatedBy: authedUser.email } }
        )

        await insertAuditLog(null, 'criteria.updated', {
          email: authedUser.email, orgId, ip: getCallerIp(request)
        }, { criteriaCount: criteria.length, wasDefault: !previousDoc })

        return handleCORS(NextResponse.json({ orgId, criteria }))
      } catch (error) {
        console.error('Admin criteria POST error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to save criteria." }, { status: 500 }))
      }
    }

    // Reset to the default 6-dimension rubric - DELETE /api/admin/criteria
    if (route === '/admin/criteria' && method === 'DELETE') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminWrite')
        if (rlRes) return handleCORS(rlRes)
        // orgCriteria scope key is _id — filter { _id: orgId } satisfies it
        await dbMutate('orgCriteria', 'deleteOne', { _id: orgId })
        await insertAuditLog(null, 'criteria.reset', {
          email: authedUser.email, orgId, ip: getCallerIp(request)
        }, {})
        return handleCORS(NextResponse.json({ orgId, criteria: DEFAULT_CRITERIA }))
      } catch (error) {
        console.error('Admin criteria DELETE error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to reset criteria." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Product documents - GET/POST/DELETE /api/product-docs
    // Confidential customer material (product sheets, pricing guides, FAQs) that
    // a manager stores so the AI buyer can later be grounded in it. Protection
    // rules, all enforced here on the server (never trusted from the client):
    //  1. Scoped by getAuthedUser().workspaceId, NOT orgId. Company emails share
    //     their domain's workspace; free-email users (gmail.com etc.) each get a
    //     private "personal:<userId>" workspace, so strangers never see each other's
    //     documents. No workspaceId -> 400, never a fallback to a shared one.
    //  2. Only a manager (or the sole owner of a personal workspace) can upload
    //     or delete. Other members may only see that documents exist (names/sizes),
    //     never the text.
    //  3. Every read/delete filters by workspaceId. A wrong-workspace id returns
    //     the same 404 as a missing one, so ids can't be probed.
    //  4. This endpoint never returns the text and nothing logs it. The only way text leaves
    //     is /api/product-context below, and only after a manager switches
    //     'use in practice calls' on (default off).
    // Stored in MongoDB Atlas (encrypted at rest by Atlas). Sent to the AI buyer (ElevenLabs)
    // only via the opt-in /api/product-context. Never sent to Gemini scoring.
    // Text paste endpoint below; file uploads (PDF/DOCX/TXT) via /product-docs/upload.
    // ---------------------------------------------------------------------
    if (route === '/product-docs' && (method === 'GET' || method === 'POST' || method === 'DELETE')) {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        const canManage = canManageProductDocs(authedUser)
        const LIMITS = PRODUCT_DOC_LIMITS
        const db = await getDb()
        const col = db.collection('productDocs')

        if (method === 'GET') {
          const docs = await dbQuery('productDocs', { workspaceId }, {
            projection: { _id: 0, id: 1, name: 1, chars: 1, uploadedAt: 1 },
            sort: { uploadedAt: -1 },
            timeoutMs: DEFAULT_QUERY_TIMEOUT_MS,
            label: 'productDocs.list',
          })
          const useInPracticeCalls = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'productDocs.useFlag' }))?.useProductDocs === true
          return handleCORS(NextResponse.json({
            workspaceKind: authedUser.isPersonalWorkspace ? 'personal' : 'company',
            workspaceLabel: authedUser.isPersonalWorkspace ? 'your private workspace' : workspaceId,
            canManage,
            useInPracticeCalls,
            limits: LIMITS,
            docs
          }))
        }

        if (!canManage) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }

        if (method === 'POST') {
          // Rate limit doc creation
          const rlBlock4 = await enforceRateLimit(request, db, authedUser.userId, 'productDoc')
          if (rlBlock4) return handleCORS(rlBlock4)

          const body = sanitizeObject(await request.json())
          const input = validateProductDocInput(body.name, body.text)
          if (!input.ok) {
            return handleCORS(NextResponse.json({ error: input.error }, { status: input.status }))
          }
          const { name, text } = input
          const existing = await col
            .find({ workspaceId }, { projection: { _id: 0, chars: 1 } })
            .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
          const quota = checkProductDocQuota(existing, text.length)
          if (!quota.ok) {
            return handleCORS(NextResponse.json({ error: quota.error }, { status: quota.status }))
          }
          const doc = {
            id: uuidv4(),
            workspaceId,
            name,
            text,
            chars: text.length,
            uploadedBy: authedUser.email,
            uploadedAt: new Date().toISOString()
          }
          await dbMutate('productDocs', 'insertOne', doc)
          console.log(`[product-docs] added id=${doc.id} workspace=${workspaceId} chars=${doc.chars}`)
          return handleCORS(NextResponse.json({ id: doc.id, name: doc.name, chars: doc.chars, uploadedAt: doc.uploadedAt }))
        }

        // DELETE ?id=<docId>
        const docId = sanitize(new URL(request.url).searchParams.get('id'))
        if (!docId || typeof docId !== 'string') {
          return handleCORS(NextResponse.json({ error: "id is required." }, { status: 400 }))
        }
        const result = await dbMutate('productDocs', 'deleteOne', { id: docId, workspaceId })
        if (!result.deletedCount) {
          return handleCORS(NextResponse.json({ error: "Document not found." }, { status: 404 }))
        }
        console.log(`[product-docs] deleted id=${docId} workspace=${workspaceId}`)
        return handleCORS(NextResponse.json({ deleted: true, id: docId }))
      } catch (error) {
        console.error('Product docs error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Product documents request failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // File upload - POST /api/product-docs/upload
    // Accepts multipart/form-data with a file (PDF, DOCX, TXT, MD, CSV).
    // Extracts text server-side, then stores via the same product doc system.
    // Max file size: 5 MB. Text extracted is validated by the same limits as
    // the paste endpoint (60K chars per doc, 200K total per workspace).
    // ---------------------------------------------------------------------
    if (route === '/product-docs/upload' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        if (!canManageProductDocs(authedUser)) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }

        // Rate limit file uploads (10 per minute per user)
        const rlDb = await getDb()
        const rlBlock = await enforceRateLimit(request, rlDb, authedUser.userId, 'upload')
        if (rlBlock) return handleCORS(rlBlock)

        const formData = await request.formData()
        const file = formData.get('file')
        const docName = formData.get('name')

        if (!file || typeof file === 'string') {
          return handleCORS(NextResponse.json({ error: "No file provided." }, { status: 400 }))
        }

        // 5 MB limit
        const MAX_FILE_BYTES = 5 * 1024 * 1024
        if (file.size > MAX_FILE_BYTES) {
          return handleCORS(NextResponse.json(
            { error: `File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum is 5 MB.` },
            { status: 400 }
          ))
        }

        const fileName = file.name || 'upload'
        const ext = fileName.split('.').pop().toLowerCase()
        let extractedText = ''

        if (['txt', 'md', 'markdown', 'csv'].includes(ext) || (file.type || '').startsWith('text/')) {
          // Plain text — read directly
          extractedText = await file.text()
        } else if (ext === 'pdf' || file.type === 'application/pdf') {
          // PDF — extract text with pdf-parse v1 (default export, no canvas dependency)
          const pdfParse = (await import('pdf-parse')).default
          const buffer = Buffer.from(await file.arrayBuffer())
          const parsed = await pdfParse(buffer)
          extractedText = parsed.text
        } else if (ext === 'docx' || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
          // DOCX — extract text with mammoth
          const mammoth = await import('mammoth')
          const buffer = Buffer.from(await file.arrayBuffer())
          const result = await mammoth.extractRawText({ buffer })
          extractedText = result.value
        } else {
          return handleCORS(NextResponse.json(
            { error: `Unsupported file type: .${ext}. Supported: PDF, DOCX, TXT, MD, CSV.` },
            { status: 400 }
          ))
        }

        // Trim and check we got something
        extractedText = extractedText.trim()
        if (!extractedText || extractedText.length < 20) {
          return handleCORS(NextResponse.json(
            { error: "Could not extract enough text from this file. The file may be empty, scanned (image-only), or password-protected." },
            { status: 400 }
          ))
        }

        // Use the same validation + quota system as the paste endpoint
        const LIMITS = PRODUCT_DOC_LIMITS
        const useName = docName || fileName.replace(/\.[^.]+$/, '')
        const input = validateProductDocInput(useName, extractedText)
        if (!input.ok) {
          return handleCORS(NextResponse.json({ error: input.error }, { status: input.status }))
        }

        const db = await getDb()
        const col = db.collection('productDocs')
        const existing = await col
          .find({ workspaceId }, { projection: { _id: 0, chars: 1 } })
          .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
        const quota = checkProductDocQuota(existing, input.text.length)
        if (!quota.ok) {
          return handleCORS(NextResponse.json({ error: quota.error }, { status: quota.status }))
        }

        const doc = {
          id: uuidv4(),
          workspaceId,
          name: input.name,
          text: input.text,
          chars: input.text.length,
          uploadedBy: authedUser.email,
          uploadedAt: new Date().toISOString(),
          sourceFile: fileName,
          sourceType: ext
        }
        await dbMutate('productDocs', 'insertOne', doc)
        console.log(`[product-docs] uploaded file=${fileName} type=${ext} id=${doc.id} workspace=${workspaceId} chars=${doc.chars}`)
        return handleCORS(NextResponse.json({
          id: doc.id, name: doc.name, chars: doc.chars,
          uploadedAt: doc.uploadedAt, sourceFile: fileName, extractedChars: extractedText.length
        }))
      } catch (error) {
        console.error('Product docs upload error:', error?.message, error?.stack?.slice(0, 500))
        const userMsg = error?.message?.includes('password')
          ? "This PDF appears to be password-protected. Please remove the password and try again."
          : error?.message?.includes('Invalid PDF')
          ? "This file does not appear to be a valid PDF. Please check the file and try again."
          : "File upload failed. The file may be corrupted or in an unsupported format."
        return handleCORS(NextResponse.json(
          { error: userMsg },
          { status: 500 }
        ))
      }
    }

    // Opt-in switch - POST /api/product-docs/settings  { enabled: boolean }
    // Off by default. Turning it on lets practice calls send the workspace's
    // product text to the voice provider (ElevenLabs). Manager (or personal-workspace
    // owner) only; the dashboard shows the disclosure before offering the switch.
    if (route === '/product-docs/settings' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        if (!canManageProductDocs(authedUser)) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const body = sanitizeObject(await request.json())
        if (typeof body.enabled !== 'boolean') {
          return handleCORS(NextResponse.json({ error: "enabled must be true or false." }, { status: 400 }))
        }
        await dbMutate('workspaceSettings', 'updateOne',
          { _id: workspaceId },
          { $set: { useProductDocs: body.enabled, updatedAt: new Date().toISOString(), updatedBy: authedUser.email } },
          { upsert: true }
        )
        console.log(`[product-docs] use_in_practice_calls=${body.enabled} workspace=${workspaceId}`)
        return handleCORS(NextResponse.json({ useInPracticeCalls: body.enabled }))
      } catch (error) {
        console.error('Product docs settings error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Failed to save the setting." }, { status: 500 }))
      }
    }

    // Product context for a practice call - GET /api/product-context
    // Any signed-in member of the workspace. Returns the capped, labelled text
    // ONLY when a manager switched the opt-in on; otherwise a fixed "no reference"
    // string. The call screen passes this to ElevenLabs as {{product_context}}
    // (the voice session is started in the browser, so the text does reach the
    // member's browser - that is the point of the feature, and the dashboard
    // disclosure says so).
    if (route === '/product-context' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json({ enabled: false, productContext: NO_PRODUCT_CONTEXT }))
        }
        const settings = await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'productContext.settings' })
        if (settings?.useProductDocs !== true) {
          return handleCORS(NextResponse.json({ enabled: false, productContext: NO_PRODUCT_CONTEXT }))
        }
        const docs = await dbQuery('productDocs', { workspaceId }, {
          projection: { _id: 0, name: 1, text: 1, uploadedAt: 1 },
          timeoutMs: DEFAULT_QUERY_TIMEOUT_MS,
          label: 'productContext.docs',
        })
        const productContext = buildProductContext(docs)
        return handleCORS(NextResponse.json({ enabled: productContext !== NO_PRODUCT_CONTEXT, productContext }))
      } catch (error) {
        console.error('Product context error:', error?.message)
        // Fail closed: a practice call must still work without the reference.
        return handleCORS(NextResponse.json({ enabled: false, productContext: NO_PRODUCT_CONTEXT }))
      }
    }

    // Scoring consistency check - GET /api/admin/score-consistency?runs=10&format=json
    // Manager-only. Scores the SAME built-in sample call several times with the real
    // scoring function (scoreTranscript, same prompt and schema as production, using
    // the manager's own org criteria) and reports how much the numbers move. Two
    // sample calls (a strong rep and a weak rep) so it also shows whether scoring can
    // tell them apart. Each run is a billed Gemini call, so runs are capped at 10 per
    // sample call and nothing is saved to the database. Default output is plain text.
    if (route === '/admin/score-consistency' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))
        { const rlDb = await getDb(); const rlRes = await enforceRateLimit(request, rlDb, authedUser.email, 'adminRead'); if (rlRes) return handleCORS(rlRes) }
        const url = new URL(request.url)
        const runs = Math.min(CONSISTENCY_MAX_RUNS, Math.max(2, parseInt(url.searchParams.get('runs') || '10', 10) || 10))

        const report = {}
        for (const [name, transcript] of Object.entries(SAMPLE_TRANSCRIPTS)) {
          const ok = []
          let failed = 0
          for (let done = 0; done < runs; done += 5) {
            const batch = Math.min(5, runs - done)
            const settled = await Promise.allSettled(
              Array.from({ length: batch }, () => scoreTranscript(transcript, 'richard', orgId))
            )
            for (const r of settled) {
              if (r.status === 'fulfilled') ok.push(r.value)
              else { failed++; console.error('[score-consistency] run failed:', r.reason?.message) }
            }
          }
          report[name] = { ...summarizeRuns(ok), failedRuns: failed }
        }

        const gap = (report.strongRep.weightedScore.mean ?? 0) - (report.weakRep.weightedScore.mean ?? 0)
        const fmt = (label, x) => x.n
          ? `${label}: average ${x.mean}, lowest ${x.min}, highest ${x.max}, spread ${x.spread} points`
          : `${label}: no successful runs`
        const verdict = (x) => x.spread === null ? 'no data'
          : x.spread <= 5 ? 'steady'
          : x.spread <= 10 ? 'some wobble'
          : 'unreliable'
        const lines = [
          `SCORING CONSISTENCY CHECK (${runs} runs per call, criteria: ${orgId})`,
          '',
          'Same call scored again and again. Smaller spread = more trustworthy scores.',
          '',
          'STRONG REP CALL',
          fmt('  Overall score', report.strongRep.weightedScore) + `  -> ${verdict(report.strongRep.weightedScore)}`,
          `  Failed runs: ${report.strongRep.failedRuns}`,
          '',
          'WEAK REP CALL (gives away 15% and free onboarding immediately)',
          fmt('  Overall score', report.weakRep.weightedScore) + `  -> ${verdict(report.weakRep.weightedScore)}`,
          `  Failed runs: ${report.weakRep.failedRuns}`,
          '',
          `Gap between average strong and weak score: ${Math.round(gap)} points (should be large and positive).`,
          '',
          'Skill by skill, spread in points (strong call / weak call):',
          ...Object.keys(report.strongRep.dimensions).map((k) =>
            `  ${k}: ${report.strongRep.dimensions[k].spread} / ${report.weakRep.dimensions[k]?.spread ?? 'n/a'}`),
          '',
          'How to read this: my own rule of thumb, not an industry standard. 5 points or less = steady, 6-10 = some wobble, over 10 = unreliable.',
          'Nothing was saved. Each run is one billed Gemini call.',
        ]
        if (url.searchParams.get('format') === 'json') {
          return handleCORS(NextResponse.json({ runs, orgId, gap: Math.round(gap), report }))
        }
        return handleCORS(new NextResponse(lines.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))
      } catch (error) {
        console.error('Score consistency error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Consistency check failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Integrations settings - /api/admin/integrations (GET, POST),
    // /api/admin/integrations/test (POST), /api/admin/integrations/events (GET),
    // /api/admin/integrations/events/retry (POST).
    // Manager (or personal-workspace owner) only, scoped by workspaceId.
    // Addresses are secrets: stored server-side, only ever returned masked.
    // A webhook gets a signing secret (shown once).
    // ---------------------------------------------------------------------
    if (route.startsWith('/admin/integrations') && (route === '/admin/integrations' || route === '/admin/integrations/test' || route === '/admin/integrations/events' || route === '/admin/integrations/events/retry')) {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        if (!canManageProductDocs(authedUser)) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, method === 'GET' ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)
        const KINDS = { slack: 'slackUrl', teams: 'teamsUrl', webhook: 'webhookUrl' }
        const view = (cfg) => ({
          slack: cfg?.slackUrl ? maskUrl(cfg.slackUrl) : null,
          teams: cfg?.teamsUrl ? maskUrl(cfg.teamsUrl) : null,
          webhook: cfg?.webhookUrl ? maskUrl(cfg.webhookUrl) : null,
        })

        if (route === '/admin/integrations' && method === 'GET') {
          const cfg = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.get' }))?.integrations
          return handleCORS(NextResponse.json({ configured: view(cfg) }))
        }

        if (route === '/admin/integrations' && method === 'POST') {
          const body = sanitizeObject(await request.json())
          const kind = body.kind
          if (!KINDS[kind]) {
            return handleCORS(NextResponse.json({ error: "Unknown integration." }, { status: 400 }))
          }
          const field = KINDS[kind]
          const existing = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.existing' }))?.integrations || {}
          const now = new Date().toISOString()
          // url === null (or empty) removes it.
          if (body.url === null || body.url === '') {
            const unset = { [`integrations.${field}`]: '' }
            if (kind === 'webhook') unset['integrations.webhookSecret'] = ''
            await dbMutate('workspaceSettings', 'updateOne', { _id: workspaceId }, { $unset: unset, $set: { updatedAt: now, updatedBy: authedUser.email } }, { upsert: true })
            console.log(`[integrations] removed ${kind} workspace=${workspaceId}`)
            await insertAuditLog(null, 'integration.removed', {
              email: authedUser.email, orgId: authedUser.orgId, ip: getCallerIp(request)
            }, { kind })
            const cfg = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.afterRemove' }))?.integrations
            return handleCORS(NextResponse.json({ configured: view(cfg) }))
          }
          const check = validateIntegrationUrl(kind, body.url)
          if (!check.ok) {
            return handleCORS(NextResponse.json({ error: check.error }, { status: 400 }))
          }
          const set = { [`integrations.${field}`]: check.url, updatedAt: now, updatedBy: authedUser.email }
          let newSecret = null
          if (kind === 'webhook' && (!existing.webhookSecret || body.rotateSecret === true)) {
            newSecret = generateWebhookSecret()
            set['integrations.webhookSecret'] = newSecret
          }
          await dbMutate('workspaceSettings', 'updateOne', { _id: workspaceId }, { $set: set }, { upsert: true })
          console.log(`[integrations] saved ${kind} workspace=${workspaceId}`)
          await insertAuditLog(null, 'integration.configured', {
            email: authedUser.email, orgId: authedUser.orgId, ip: getCallerIp(request)
          }, { kind, rotatedSecret: !!newSecret })
          const cfg = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.afterSave' }))?.integrations
          // The signing secret is shown only in this response.
          return handleCORS(NextResponse.json({ configured: view(cfg), newSecret }))
        }

        if (route === '/admin/integrations/test' && method === 'POST') {
          const body = sanitizeObject(await request.json())
          const kind = body.kind
          if (!KINDS[kind]) {
            return handleCORS(NextResponse.json({ error: "Unknown integration." }, { status: 400 }))
          }
          const cfg = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.test' }))?.integrations
          if (!cfg?.[KINDS[kind]]) {
            return handleCORS(NextResponse.json({ error: "Save an address first." }, { status: 400 }))
          }
          const result = await sendIntegration(kind, cfg[KINDS[kind]], cfg.webhookSecret, buildTestPayload())
          return handleCORS(NextResponse.json({
            ok: result.ok === true,
            detail: result.ok ? 'Sent. Check the channel or your receiving system.' : `Failed (${result.error || result.status}).`
          }))
        }

        // ---- Webhook event log — GET /api/admin/integrations/events ----
        // Returns the last 50 events for this workspace, most recent first.
        if (route === '/admin/integrations/events' && method === 'GET') {
          const eventsCol = db.collection('webhookEvents')
          const events = await eventsCol.find({ workspaceId })
            .sort({ createdAt: -1 })
            .limit(50)
            .project({ _id: 0, id: 1, event: 1, status: 1, retryCount: 1, createdAt: 1, lastAttemptAt: 1, deliveries: 1 })
            .toArray()
          return handleCORS(NextResponse.json({ events, supportedEvents: EVENT_TYPES }))
        }

        // ---- Retry a failed webhook event — POST /api/admin/integrations/events/retry ----
        // Re-sends the original payload to all configured channels and updates the log.
        if (route === '/admin/integrations/events/retry' && method === 'POST') {
          const body = await request.json()
          const eventId = body.eventId
          if (!eventId) {
            return handleCORS(NextResponse.json({ error: "eventId is required." }, { status: 400 }))
          }
          const eventsCol = db.collection('webhookEvents')
          const eventDoc = await eventsCol.findOne({ id: eventId, workspaceId })
          if (!eventDoc) {
            return handleCORS(NextResponse.json({ error: "Event not found." }, { status: 404 }))
          }
          if (eventDoc.retryCount >= 3) {
            return handleCORS(NextResponse.json({ error: "Maximum retries (3) reached for this event." }, { status: 409 }))
          }
          // Re-send to all configured channels using the stored payload.
          const cfg = (await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'integrations.retry' }))?.integrations
          if (!cfg) {
            return handleCORS(NextResponse.json({ error: "No integrations configured." }, { status: 400 }))
          }
          const retryJobs = []
          if (cfg.slackUrl) retryJobs.push(['slack', sendIntegration('slack', cfg.slackUrl, null, eventDoc.payload)])
          if (cfg.teamsUrl) retryJobs.push(['teams', sendIntegration('teams', cfg.teamsUrl, null, eventDoc.payload)])
          if (cfg.webhookUrl) retryJobs.push(['webhook', sendIntegration('webhook', cfg.webhookUrl, cfg.webhookSecret, eventDoc.payload)])
          if (!retryJobs.length) {
            return handleCORS(NextResponse.json({ error: "No channels configured to retry." }, { status: 400 }))
          }
          const retryResults = await Promise.allSettled(retryJobs.map(([, p]) => p))
          const deliveries = retryResults.map((r, k) => ({
            channel: retryJobs[k][0],
            ok: r.status === 'fulfilled' && r.value.ok,
            status: r.status === 'fulfilled' ? (r.value.status || null) : null,
            error: r.status === 'fulfilled' ? (r.value.error || null) : 'promise_rejected',
          }))
          const anyFailed = deliveries.some((d) => !d.ok)
          const newStatus = anyFailed ? (deliveries.some((d) => d.ok) ? 'partial' : 'failed') : 'delivered'
          // webhookEvents ID_ONLY_BYPASS covers { id } filter
          await dbMutate('webhookEvents', 'updateOne', { id: eventId }, {
            $set: { deliveries, status: newStatus, lastAttemptAt: new Date().toISOString() },
            $inc: { retryCount: 1 },
          })
          return handleCORS(NextResponse.json({ ok: !anyFailed, status: newStatus, deliveries, retryCount: eventDoc.retryCount + 1 }))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('Integrations error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Integrations request failed." }, { status: 500 }))
      }
    }

    // CSV export of practice sessions - GET /api/admin/export-sessions
    // Manager (or personal-workspace owner) only. Company workspace: every session in
    // the org. Personal (free-email) workspace: only the caller's own sessions,
    // never the shared "gmail.com" pool. Capped at 5,000 rows; transcripts are not stored
    // in sessions so none are exported.
    if (route === '/admin/export-sessions' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (!authedUser.workspaceId || !authedUser.orgId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        if (!canManageProductDocs(authedUser)) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const filter = authedUser.isPersonalWorkspace
          ? { orgId: authedUser.orgId, userEmail: authedUser.email }
          : { orgId: authedUser.orgId }
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminRead')
        if (rlRes) return handleCORS(rlRes)
        const rows = await dbRead(
          async (db) => db.collection('sessions')
            .find(filter, { projection: { _id: 0 } })
            .sort({ createdAt: -1 })
            .limit(5000)
            .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray(),
          'sessions.export'
        )
        const columns = ['createdAt', 'userEmail', 'persona', 'finalScore', 'grade', 'procurementScore', 'enablementScore', 'qualificationStatus', 'hostilityReached', 'verdict']
        const csv = toCsv(rows, columns)
        return handleCORS(new NextResponse(csv, { headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="repready-sessions.csv"'
        } }))
      } catch (error) {
        console.error('Export sessions error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Export failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // CRM link (Sprints 67-68): HubSpot, Salesforce or Zoho CRM, one per workspace.
    // The customer's admin creates an API client in their own CRM and pastes its
    // credentials here; RepReady hosts no marketplace app. Credentials are secrets:
    // stored server-side in workspaceSettings.crm, never returned (masked label only).
    //   Manager (or personal-workspace owner): /api/admin/crm (GET, POST, DELETE),
    //                                          /api/admin/crm/settings (POST)
    //   Any signed-in member, own deals only:   /api/crm/deals, /api/crm/deal-context,
    //                                          /api/crm/log-practice (POST)
    // Own-deals-only is enforced HERE by matching the deal owner to the rep's sign-in
    // email. The CRM credentials themselves are workspace-wide (Salesforce acts as the
    // app's "Run As" user), so the CRM does not enforce it for us.
    // ---------------------------------------------------------------------
    if (route === '/admin/crm' || route === '/admin/crm/settings') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        if (!canManageProductDocs(authedUser)) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, method === 'GET' ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)
        const col = db.collection('workspaceSettings')
        const status = async () => {
          const doc = await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'crm.status' })
          const adapter = getCrmAdapter(doc?.crm?.provider)
          const connected = !!(adapter && doc?.crm?.creds)
          return {
            connected,
            provider: connected ? adapter.id : null,
            providerLabel: connected ? adapter.label : null,
            credentials: connected ? adapter.mask(doc.crm.creds) : null,
            useDealContext: doc?.crmUseDealContext === true,
            writeback: doc?.crmWriteback === true,
            providers: Object.values(CRM_PROVIDERS).map((a) => ({ id: a.id, label: a.label })),
          }
        }

        if (route === '/admin/crm' && method === 'GET') {
          return handleCORS(NextResponse.json(await status()))
        }

        if (route === '/admin/crm' && method === 'POST') {
          const body = sanitizeObject(await request.json())
          const adapter = getCrmAdapter(body?.provider)
          if (!adapter) {
            return handleCORS(NextResponse.json({ error: "Choose HubSpot, Salesforce or Zoho CRM." }, { status: 400 }))
          }
          const parsed = adapter.parseCreds(body)
          if (!parsed.ok) {
            return handleCORS(NextResponse.json({ error: parsed.error }, { status: 400 }))
          }
          const check = await adapter.verify(fetch, parsed.creds)
          if (!check.ok) {
            return handleCORS(NextResponse.json({ error: check.error }, { status: 400 }))
          }
          await dbMutate('workspaceSettings', 'updateOne',
            { _id: workspaceId },
            { $set: { crm: { provider: adapter.id, creds: parsed.creds, connectedAt: new Date().toISOString(), connectedBy: authedUser.email }, crmUseDealContext: false, crmWriteback: false } },
            { upsert: true }
          )
          forgetCrmSession(workspaceId)
          console.log(`[crm] connected provider=${adapter.id} workspace=${workspaceId}`)
          return handleCORS(NextResponse.json(await status()))
        }

        if (route === '/admin/crm' && method === 'DELETE') {
          await dbMutate('workspaceSettings', 'updateOne',
            { _id: workspaceId },
            { $unset: { crm: '', crmUseDealContext: '', crmWriteback: '' } }
          )
          forgetCrmSession(workspaceId)
          console.log(`[crm] disconnected workspace=${workspaceId}`)
          return handleCORS(NextResponse.json(await status()))
        }

        if (route === '/admin/crm/settings' && method === 'POST') {
          const body = sanitizeObject(await request.json())
          const current = await status()
          if (!current.connected) {
            return handleCORS(NextResponse.json({ error: "Connect your CRM first." }, { status: 400 }))
          }
          const set = {}
          if (typeof body.useDealContext === 'boolean') set.crmUseDealContext = body.useDealContext
          if (typeof body.writeback === 'boolean') set.crmWriteback = body.writeback
          if (!Object.keys(set).length) {
            return handleCORS(NextResponse.json({ error: "Nothing to change." }, { status: 400 }))
          }
          await dbMutate('workspaceSettings', 'updateOne', { _id: workspaceId }, { $set: set })
          console.log(`[crm] settings ${JSON.stringify(set)} workspace=${workspaceId}`)
          return handleCORS(NextResponse.json(await status()))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('CRM admin error:', error?.message)
        return handleCORS(NextResponse.json({ error: "CRM request failed." }, { status: 500 }))
      }
    }

    // GET /api/admin/integration-health — CRM + Gong token health check
    // Returns connectivity status for each configured integration.
    // Manager-only, org-scoped. Does not reveal credentials.
    if (route === '/admin/integration-health' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) return handleCORS(NextResponse.json({ error: 'Unable to determine workspace' }, { status: 400 }))
        if (!canManageProductDocs(authedUser)) return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminRead')
        if (rlRes) return handleCORS(rlRes)

        const doc = await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'health.settings' })
        const result = { checkedAt: new Date().toISOString(), crm: null, gong: null }

        // CRM health
        const adapter = getCrmAdapter(doc?.crm?.provider)
        if (adapter && doc?.crm?.creds) {
          try {
            const check = await adapter.verify(fetch, doc.crm.creds)
            result.crm = {
              provider: adapter.id,
              providerLabel: adapter.label,
              status: check.ok ? 'healthy' : 'error',
              error: check.ok ? null : (check.error || 'Verification failed'),
              connectedAt: doc.crm.connectedAt || null,
              connectedBy: doc.crm.connectedBy || null,
            }
          } catch (e) {
            result.crm = {
              provider: adapter.id,
              providerLabel: adapter.label,
              status: 'error',
              error: e?.message || 'Connection failed',
              connectedAt: doc.crm.connectedAt || null,
              connectedBy: doc.crm.connectedBy || null,
            }
          }
        } else {
          result.crm = { status: 'not_configured' }
        }

        // Gong health
        if (doc?.gong?.creds) {
          try {
            const check = await verifyGong(fetch, doc.gong.creds)
            result.gong = {
              status: check.ok ? 'healthy' : 'error',
              error: check.ok ? null : (check.error || 'Verification failed'),
              enabled: doc.gongEnabled === true,
              connectedAt: doc.gong.connectedAt || null,
              connectedBy: doc.gong.connectedBy || null,
            }
          } catch (e) {
            result.gong = {
              status: 'error',
              error: e?.message || 'Connection failed',
              enabled: doc.gongEnabled === true,
              connectedAt: doc.gong.connectedAt || null,
              connectedBy: doc.gong.connectedBy || null,
            }
          }
        } else {
          result.gong = { status: 'not_configured' }
        }

        return handleCORS(NextResponse.json(result))
      } catch (error) {
        console.error('Integration health check error:', error?.message)
        return handleCORS(NextResponse.json({ error: 'Health check failed.' }, { status: 500 }))
      }
    }

    if (route === '/crm/deals' || route === '/crm/deal-context' || route === '/crm/log-practice') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        const doc = workspaceId ? await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'crm.deals.settings' }) : null
        const adapter = getCrmAdapter(doc?.crm?.provider)
        if (!adapter || !doc?.crm?.creds) {
          return handleCORS(NextResponse.json({ enabled: false, deals: [] }))
        }
        // Cheap switch checks first so a disabled workspace makes no calls to the CRM.
        const wantsContext = doc.crmUseDealContext === true
        const wantsWriteback = doc.crmWriteback === true
        if ((route !== '/crm/log-practice' && !wantsContext) || (route === '/crm/log-practice' && !wantsWriteback)) {
          return handleCORS(NextResponse.json(route === '/crm/log-practice'
            ? { logged: false, reason: 'not_enabled' }
            : route === '/crm/deal-context' ? { enabled: false, dealContext: NO_DEAL_CONTEXT } : { enabled: false, deals: [] }))
        }

        // Shared: sign in to the CRM and find the rep's own owner id (exact email match).
        // Cached in memory for a few minutes; any CRM error below drops the cache.
        const sess = await openCrmSession(adapter, fetch, doc.crm.creds, workspaceId, authedUser.email)
        if (!sess.ok) {
          forgetCrmSession(workspaceId)
          console.warn(`[crm] sign-in/owner lookup failed provider=${adapter.id} workspace=${workspaceId}`)
          return handleCORS(NextResponse.json({ enabled: false, deals: [], error: sess.error }))
        }
        const ctx = sess.ctx
        const ownerId = sess.ownerId

        if (route === '/crm/deals' && method === 'GET') {
          if (!ownerId) {
            return handleCORS(NextResponse.json({ enabled: true, deals: [], message: `No ${adapter.label} user found with your sign-in email.` }))
          }
          const [list, labels] = await Promise.all([adapter.listDeals(fetch, ctx, ownerId, 25), adapter.stageLabels(fetch, ctx)])
          if (!list.ok) {
            forgetCrmSession(workspaceId)
            return handleCORS(NextResponse.json({ enabled: true, deals: [], error: list.error }))
          }
          return handleCORS(NextResponse.json({
            enabled: true,
            deals: list.deals.map((d) => ({ id: d.id, name: d.name, amount: d.amount, stage: labels[d.stage] || d.stage, closeDate: d.closeDate }))
          }))
        }

        if (route === '/crm/deal-context' && method === 'GET') {
          if (!ownerId) {
            return handleCORS(NextResponse.json({ enabled: false, dealContext: NO_DEAL_CONTEXT }))
          }
          const dealId = sanitize(new URL(request.url).searchParams.get('dealId'))
          if (!adapter.isValidDealId(dealId)) {
            return handleCORS(NextResponse.json({ error: "Invalid deal." }, { status: 400 }))
          }
          const got = await adapter.getDeal(fetch, ctx, dealId)
          // Same answer for "not found" and "not yours" so ids cannot be probed.
          if (!got.ok || !got.deal || got.deal.ownerId !== ownerId) {
            return handleCORS(NextResponse.json({ enabled: false, dealContext: NO_DEAL_CONTEXT }))
          }
          const labels = await adapter.stageLabels(fetch, ctx)
          return handleCORS(NextResponse.json({ enabled: true, dealContext: buildDealContext(got.deal, labels) }))
        }

        if (route === '/crm/log-practice' && method === 'POST') {
          if (!ownerId) {
            return handleCORS(NextResponse.json({ logged: false, reason: 'not_enabled' }))
          }
          const body = sanitizeObject(await request.json())
          const dealId = body.dealId
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          if (!adapter.isValidDealId(dealId) || !sessionId) {
            return handleCORS(NextResponse.json({ error: "dealId and sessionId are required." }, { status: 400 }))
          }
          const session = await dbQuery('sessions', { id: sessionId, userEmail: authedUser.email }, { one: true, label: 'sessions.crmLogPractice' })
          if (!session) {
            return handleCORS(NextResponse.json({ error: "Session not found." }, { status: 404 }))
          }
          const got = await adapter.getDeal(fetch, ctx, dealId)
          if (!got.ok || !got.deal || got.deal.ownerId !== ownerId) {
            return handleCORS(NextResponse.json({ logged: false, reason: 'deal_not_yours' }, { status: 403 }))
          }
          // Claim once: a retry or double-click can never write two notes.
          const claim = await dbMutate('sessions', 'updateOne',
            { id: sessionId, userEmail: authedUser.email, crmNoteLoggedAt: { $exists: false } },
            { $set: { crmNoteLoggedAt: new Date().toISOString(), crmDealId: dealId } }
          )
          if (!claim.matchedCount) {
            return handleCORS(NextResponse.json({ logged: false, reason: 'already_logged' }))
          }
          const PERSONA_LABELS = { richard: 'Richard Vance', sandra: 'Sandra Chen', priya: 'Priya Malhotra', rakesh: 'Rakesh Iyer' }
          const created = await adapter.createNote(fetch, ctx, got.deal, session, PERSONA_LABELS[session.persona] || session.persona, ownerId)
          if (!created.ok) {
            // Release the claim so the rep can retry.
            await dbMutate('sessions', 'updateOne', { id: sessionId }, { $unset: { crmNoteLoggedAt: '', crmDealId: '' } })
            forgetCrmSession(workspaceId)
            console.warn(`[crm] note failed provider=${adapter.id} workspace=${workspaceId}`)
            return handleCORS(NextResponse.json({ logged: false, error: created.error }, { status: 502 }))
          }
          return handleCORS(NextResponse.json({ logged: true }))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('CRM error:', error?.message)
        return handleCORS(NextResponse.json({ enabled: false, deals: [], error: "CRM request failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Google Calendar integration (Sprint 94). Manager connects via OAuth;
    // reps see upcoming meetings with prep links that pre-load deal context.
    //   Manager: POST /api/admin/calendar/connect, POST /api/admin/calendar/disconnect
    //   Any signed-in member: GET /api/calendar/upcoming, GET /api/calendar/auth-url
    // Calendar tokens are stored in workspaceSettings.calendar.
    // ---------------------------------------------------------------------
    if (route === '/calendar/auth-url') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        const config = getCalendarConfig()
        if (!config.configured) {
          return handleCORS(NextResponse.json({ error: 'Google Calendar not configured. Admin must set GOOGLE_CALENDAR_CLIENT_ID, GOOGLE_CALENDAR_CLIENT_SECRET, and GOOGLE_CALENDAR_REDIRECT_URI.' }, { status: 501 }))
        }
        const secret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET
        const state = signState(secret, { workspaceId: authedUser.workspaceId, email: authedUser.email, ts: Date.now() })
        const url = buildAuthUrl(config.clientId, config.redirectUri, state)
        return handleCORS(NextResponse.json({ url }))
      } catch (err) {
        console.error('[calendar] auth-url error:', err?.message)
        return handleCORS(NextResponse.json({ error: 'Failed to generate auth URL' }, { status: 500 }))
      }
    }

    if (route === '/admin/calendar/connect' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (!canManageProductDocs(authedUser)) return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        const config = getCalendarConfig()
        if (!config.configured) return handleCORS(NextResponse.json({ error: 'Google Calendar not configured.' }, { status: 501 }))

        const body = sanitizeObject(await request.json())
        const { code, state: stateParam } = body
        if (!code) return handleCORS(NextResponse.json({ error: 'Authorization code required.' }, { status: 400 }))

        // Verify state if provided (CSRF protection)
        if (stateParam) {
          const secret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET
          const payload = verifyState(secret, stateParam)
          if (!payload || payload.workspaceId !== authedUser.workspaceId) {
            return handleCORS(NextResponse.json({ error: 'Invalid state parameter.' }, { status: 400 }))
          }
          // State tokens older than 10 minutes are suspicious
          if (Date.now() - payload.ts > 10 * 60 * 1000) {
            return handleCORS(NextResponse.json({ error: 'State token expired. Please retry.' }, { status: 400 }))
          }
        }

        const result = await exchangeCode(fetch, config.clientId, config.clientSecret, config.redirectUri, code)
        if (!result.ok) return handleCORS(NextResponse.json({ error: result.error }, { status: 502 }))

        await dbMutate('workspaceSettings', 'updateOne',
          { _id: authedUser.workspaceId },
          { $set: {
            'calendar.provider': 'google',
            'calendar.tokens': result.tokens,
            'calendar.connectedBy': authedUser.email,
            'calendar.connectedAt': new Date().toISOString(),
          }},
          { upsert: true }
        )
        await insertAuditLog(null, 'calendar.connected', {
          email: authedUser.email, orgId: authedUser.orgId, ip: getCallerIp(request)
        }, { provider: 'google' })
        return handleCORS(NextResponse.json({ connected: true }))
      } catch (err) {
        console.error('[calendar] connect error:', err?.message)
        return handleCORS(NextResponse.json({ error: 'Calendar connection failed.' }, { status: 500 }))
      }
    }

    if (route === '/admin/calendar/disconnect' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (!canManageProductDocs(authedUser)) return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        await dbMutate('workspaceSettings', 'updateOne',
          { _id: authedUser.workspaceId },
          { $unset: { calendar: '' } }
        )
        await insertAuditLog(null, 'calendar.disconnected', {
          email: authedUser.email, orgId: authedUser.orgId, ip: getCallerIp(request)
        }, { provider: 'google' })
        return handleCORS(NextResponse.json({ disconnected: true }))
      } catch (err) {
        console.error('[calendar] disconnect error:', err?.message)
        return handleCORS(NextResponse.json({ error: 'Calendar disconnect failed.' }, { status: 500 }))
      }
    }

    if (route === '/calendar/upcoming') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        const config = getCalendarConfig()
        if (!config.configured) {
          return handleCORS(NextResponse.json({ connected: false, events: [] }))
        }
        const wsDoc = await dbQuery('workspaceSettings', { _id: authedUser.workspaceId }, { one: true, label: 'calendar.upcoming.settings' })
        if (!wsDoc?.calendar?.tokens) {
          return handleCORS(NextResponse.json({ connected: false, events: [] }))
        }

        // Get a valid access token (refresh if needed)
        const tokenResult = await getValidToken(fetch, config, wsDoc.calendar.tokens)
        if (!tokenResult.ok) {
          return handleCORS(NextResponse.json({ connected: false, error: tokenResult.error, events: [] }))
        }
        // Persist refreshed tokens
        if (tokenResult.refreshed && tokenResult.newTokens) {
          await dbMutate('workspaceSettings', 'updateOne',
            { _id: authedUser.workspaceId },
            { $set: { 'calendar.tokens': tokenResult.newTokens } }
          )
        }

        const days = Math.min(parseInt(new URL(request.url).searchParams.get('days') || '7'), 14)
        const eventsResult = await fetchUpcomingEvents(fetch, tokenResult.accessToken, { days })
        if (!eventsResult.ok) {
          return handleCORS(NextResponse.json({ connected: true, error: eventsResult.error, events: [] }))
        }

        // Cross-reference with CRM deals if available
        let enrichedEvents = eventsResult.events
        if (wsDoc?.crm?.provider && wsDoc?.crm?.creds) {
          try {
            const adapter = getCrmAdapter(wsDoc.crm.provider)
            if (adapter) {
              const ctx = await openCrmSession(authedUser.workspaceId, wsDoc.crm.provider, wsDoc.crm.creds)
              if (ctx) {
                const ownerId = await adapter.findOwner(fetch, ctx, authedUser.email)
                if (ownerId) {
                  const dealsResult = await adapter.listDeals(fetch, ctx, ownerId)
                  if (dealsResult.ok) {
                    enrichedEvents = matchEventsToDeal(enrichedEvents, dealsResult.deals)
                  }
                }
              }
            }
          } catch (crmErr) {
            console.warn('[calendar] CRM deal matching skipped:', crmErr?.message)
          }
        }

        // Add prep links
        const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://repready.site'
        enrichedEvents = enrichedEvents.map(e => ({
          ...e,
          prepLink: buildPrepLink(baseUrl, e, e.matchedDeal?.id || null),
        }))

        return handleCORS(NextResponse.json({ connected: true, events: enrichedEvents }))
      } catch (err) {
        console.error('[calendar] upcoming error:', err?.message)
        return handleCORS(NextResponse.json({ connected: false, events: [], error: 'Failed to fetch calendar.' }, { status: 500 }))
      }
    }

    if (route === '/admin/calendar/status') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        const config = getCalendarConfig()
        if (!config.configured) {
          return handleCORS(NextResponse.json({ configured: false, connected: false }))
        }
        const wsDoc = await dbQuery('workspaceSettings', { _id: authedUser.workspaceId }, { one: true })
        const connected = !!(wsDoc?.calendar?.tokens?.accessToken)
        return handleCORS(NextResponse.json({
          configured: true,
          connected,
          connectedBy: connected ? wsDoc.calendar.connectedBy : null,
          connectedAt: connected ? wsDoc.calendar.connectedAt : null,
        }))
      } catch (err) {
        console.error('[calendar] status error:', err?.message)
        return handleCORS(NextResponse.json({ error: 'Failed to check status.' }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Gong import (Sprint 69). The customer's Gong admin creates an access key +
    // secret (Settings, Ecosystem, API) and pastes them here. Secrets are stored
    // server-side in workspaceSettings.gong and never returned (masked label only).
    //   Manager (or personal-workspace owner): /api/admin/gong (GET, POST, DELETE),
    //                                          /api/admin/gong/settings (POST { enabled })
    //   Any signed-in member, own calls only:   GET /api/gong/calls, POST /api/gong/import
    // Gong keys see every call in the account, so own-calls-only is enforced HERE:
    // the call's primary user or a participant email must match the rep's sign-in email.
    // An import creates a normal realCalls record (same as a pasted transcript), so the
    // existing speaker-confirmation and scoring flow runs unchanged.
    // ---------------------------------------------------------------------
    if (route === '/admin/gong' || route === '/admin/gong/settings') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        if (!canManageProductDocs(authedUser)) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, method === 'GET' ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)
        const status = async () => {
          const doc = await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'gong.status' })
          const connected = !!doc?.gong?.creds
          return {
            connected,
            credentials: connected ? maskGong(doc.gong.creds) : null,
            enabled: doc?.gongEnabled === true,
          }
        }

        if (route === '/admin/gong' && method === 'GET') {
          return handleCORS(NextResponse.json(await status()))
        }

        if (route === '/admin/gong' && method === 'POST') {
          const body = sanitizeObject(await request.json())
          const parsed = parseGongCreds(body)
          if (!parsed.ok) {
            return handleCORS(NextResponse.json({ error: parsed.error }, { status: 400 }))
          }
          const check = await verifyGong(fetch, parsed.creds)
          if (!check.ok) {
            return handleCORS(NextResponse.json({ error: check.error }, { status: 400 }))
          }
          await dbMutate('workspaceSettings', 'updateOne',
            { _id: workspaceId },
            { $set: { gong: { creds: parsed.creds, connectedAt: new Date().toISOString(), connectedBy: authedUser.email }, gongEnabled: false } },
            { upsert: true }
          )
          forgetGongUsers(`${workspaceId}`)
          console.log(`[gong] connected workspace=${workspaceId}`)
          return handleCORS(NextResponse.json(await status()))
        }

        if (route === '/admin/gong' && method === 'DELETE') {
          await dbMutate('workspaceSettings', 'updateOne', { _id: workspaceId }, { $unset: { gong: '', gongEnabled: '' } })
          forgetGongUsers(`${workspaceId}`)
          console.log(`[gong] disconnected workspace=${workspaceId}`)
          return handleCORS(NextResponse.json(await status()))
        }

        if (route === '/admin/gong/settings' && method === 'POST') {
          const body = sanitizeObject(await request.json())
          const current = await status()
          if (!current.connected) {
            return handleCORS(NextResponse.json({ error: "Connect Gong first." }, { status: 400 }))
          }
          if (typeof body.enabled !== 'boolean') {
            return handleCORS(NextResponse.json({ error: "Nothing to change." }, { status: 400 }))
          }
          await dbMutate('workspaceSettings', 'updateOne', { _id: workspaceId }, { $set: { gongEnabled: body.enabled } })
          console.log(`[gong] enabled=${body.enabled} workspace=${workspaceId}`)
          return handleCORS(NextResponse.json(await status()))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('Gong admin error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Gong request failed." }, { status: 500 }))
      }
    }

    if ((route === '/gong/calls' && method === 'GET') || (route === '/gong/import' && method === 'POST')) {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        const db = await getDb()
        const doc = workspaceId ? await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'gong.calls.settings' }) : null
        const creds = doc?.gong?.creds
        if (!creds || doc.gongEnabled !== true) {
          return handleCORS(NextResponse.json({ enabled: false, calls: [] }))
        }
        const user = await findGongUserId(fetch, creds, authedUser.email, `${workspaceId}`)
        if (!user.ok) {
          forgetGongUsers(`${workspaceId}`)
          return handleCORS(NextResponse.json({ enabled: false, calls: [], error: user.error }))
        }

        if (route === '/gong/calls') {
          if (!user.userId) {
            return handleCORS(NextResponse.json({ enabled: true, calls: [], message: "No Gong user found with your sign-in email." }))
          }
          const list = await listGongCalls(fetch, creds, user.userId)
          if (!list.ok) {
            return handleCORS(NextResponse.json({ enabled: true, calls: [], error: list.error }))
          }
          return handleCORS(NextResponse.json({
            enabled: true,
            calls: list.calls.map((c) => ({ id: c.id, title: c.title, started: c.started, durationSeconds: c.durationSeconds }))
          }))
        }

        // POST /gong/import
        const orgId = authedUser.orgId
        if (!orgId) {
          return handleCORS(NextResponse.json({ error: "Unable to determine organization from account email" }, { status: 400 }))
        }
        const body = sanitizeObject(await request.json())
        const callId = body?.callId
        if (!isValidGongCallId(callId)) {
          return handleCORS(NextResponse.json({ error: "Invalid call." }, { status: 400 }))
        }
        const got = await getGongCall(fetch, creds, callId)
        // Same answer for "not found" and "not yours" so ids cannot be probed.
        if (!got.ok || !isRepsCall(got.call, user.userId, authedUser.email)) {
          return handleCORS(NextResponse.json({ error: "That call was not found in your Gong calls." }, { status: 404 }))
        }
        const tr = await getGongTranscript(fetch, creds, callId, got.call.started)
        if (!tr.ok) {
          return handleCORS(NextResponse.json({ error: tr.error }, { status: 502 }))
        }
        if (!tr.transcript || !tr.transcript.length) {
          return handleCORS(NextResponse.json({ error: "Gong has no transcript for this call yet. Transcripts can take a while after a call ends." }, { status: 409 }))
        }
        const { lines, labels, chars, labelBySpeaker } = buildLabeledLines(got.call.parties, tr.transcript)
        const record = {
          id: uuidv4(),
          orgId,
          workspaceId,
          userEmail: authedUser.email,
          createdAt: new Date().toISOString(),
          source: 'gong',
          gongCallId: callId,
        }
        // Same outcomes as a pasted transcript, plus a length cap (the scoring call has to finish on Vercel Hobby).
        const unsupported = labels.length === 0 ? 'no_labels_detected'
          : labels.length === 1 ? 'single_speaker'
          : labels.length > 2 ? 'speaker_count'
          : chars > GONG_MAX_TRANSCRIPT_CHARS ? 'too_long' : null
        if (unsupported) {
          record.status = 'unsupported'
          record.unsupportedReason = unsupported
          await dbMutate('realCalls', 'insertOne', record)
          return handleCORS(NextResponse.json({ id: record.id, status: 'unsupported', reason: unsupported }))
        }
        record.status = 'ready_for_confirmation'
        record.pastedLines = lines
        await dbMutate('realCalls', 'insertOne', record)
        // Gong parties tell us who is internal: pre-select the likely rep so the confirm step is one click.
        const me = got.call.parties.find((p) => p.email === String(authedUser.email).toLowerCase())
        const speakers = labels.map((label) => {
          const first = lines.find((l) => l.label === label)
          return { label, snippet: first ? first.text.slice(0, 300) : '' }
        })
        return handleCORS(NextResponse.json({
          id: record.id, status: 'ready_for_confirmation', speakers,
          suggestedRepLabel: (me?.speakerId && labelBySpeaker[me.speakerId]) || null
        }))
      } catch (error) {
        console.error('Gong error:', error?.message)
        return handleCORS(NextResponse.json({ enabled: false, calls: [], error: "Gong request failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Assigned practice (Sprint 70). A manager assigns "practice <buyer>, optionally
    // focusing a skill, by <date>" to named reps or everyone in the org, and sees who
    // has done it. Completion is DERIVED from the existing sessions collection (rep +
    // buyer + saved after the assignment + score >= optional minimum); the session-save
    // and scoring paths are untouched. Scoped by the legacy orgId (same as sessions and
    // the manager dashboard). Free-email orgs (gmail.com etc.) are one big shared bucket,
    // so assignments are refused there rather than shown to strangers.
    //   Manager: GET/POST/DELETE /api/admin/assignments
    //   Any signed-in member: GET /api/assignments/mine (own status only)
    // ---------------------------------------------------------------------
    if (route === '/admin/assignments' || (route === '/assignments/mine' && method === 'GET')) {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) {
          return handleCORS(NextResponse.json({ error: "Unable to determine organization from account email" }, { status: 400 }))
        }
        const sharedOrg = authedUser.isPersonalWorkspace === true
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, (route === '/assignments/mine' || method === 'GET') ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)
        const acol = db.collection('assignments')

        if (route === '/assignments/mine') {
          if (sharedOrg) return handleCORS(NextResponse.json({ assignments: [] }))
          const list = await dbRead(
            async (db) => db.collection('assignments').find({ orgId }).sort({ createdAt: -1 }).limit(ASSIGNMENT_LIMITS.maxOpenPerOrg).maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray(),
            'assignments.mine.list'
          )
          const mySessions = await dbRead(
            async (db) => db.collection('sessions')
              .find({ orgId, userEmail: authedUser.email }, { projection: { persona: 1, finalScore: 1, createdAt: 1 } })
              .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray(),
            'assignments.mine.sessions'
          )
          return handleCORS(NextResponse.json({ assignments: assignmentsForRep(list, authedUser.email, mySessions) }))
        }

        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }
        if (sharedOrg) {
          return handleCORS(NextResponse.json({ error: "Assignments need a company email domain; free email accounts (like gmail.com) share one bucket with strangers." }, { status: 400 }))
        }

        if (method === 'GET') {
          const list = await acol.find({ orgId }).sort({ createdAt: -1 }).limit(ASSIGNMENT_LIMITS.maxOpenPerOrg).maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
          const earliest = list.length ? list[list.length - 1].createdAt : null
          const sessions = earliest
            ? await dbQuery('sessions', { orgId, createdAt: { $gte: earliest } }, { projection: { userEmail: 1, persona: 1, finalScore: 1, createdAt: 1 }, limit: 20000, timeoutMs: HEAVY_QUERY_TIMEOUT_MS, label: 'assignments.sessions' })
            : []
          const known = await db.collection('sessions').distinct('userEmail', { orgId })
          const byEmail = {}
          for (const x of sessions) { const e = String(x.userEmail || '').toLowerCase(); (byEmail[e] = byEmail[e] || []).push(x) }
          return handleCORS(NextResponse.json({
            assignments: list.map((a) => ({
              id: a.id, title: a.title, persona: a.persona, focus: a.focus, note: a.note, dueDate: a.dueDate,
              minScore: a.minScore, assignees: a.assignees || [], createdAt: a.createdAt, createdBy: a.createdBy,
              progress: evaluateAssignment(a, byEmail, known.filter(Boolean)),
            })),
            limits: ASSIGNMENT_LIMITS,
          }))
        }

        if (method === 'POST') {
          const body = sanitizeObject(await request.json())
          const checked = validateAssignmentInput(body, { orgDomain: orgId })
          if (!checked.ok) {
            return handleCORS(NextResponse.json({ error: checked.error }, { status: 400 }))
          }
          if ((await acol.countDocuments({ orgId }, { maxTimeMS: DEFAULT_QUERY_TIMEOUT_MS })) >= ASSIGNMENT_LIMITS.maxOpenPerOrg) {
            return handleCORS(NextResponse.json({ error: `You have ${ASSIGNMENT_LIMITS.maxOpenPerOrg} assignments. Delete an old one first.` }, { status: 409 }))
          }
          const doc = { id: uuidv4(), orgId, createdBy: authedUser.email, createdAt: new Date().toISOString(), ...checked.value }
          await dbMutate('assignments', 'insertOne', doc)
          console.log(`[assignments] created org=${orgId}`)
          // Emit assignment.created webhook event (best-effort, never delays response).
          emitWebhookEvent(authedUser.workspaceId, buildAssignmentCreatedPayload(doc)).catch(() => {})
          return handleCORS(NextResponse.json({ id: doc.id }))
        }

        if (method === 'DELETE') {
          const id = sanitize(new URL(request.url).searchParams.get('id')) || ''
          const r = await dbMutate('assignments', 'deleteOne', { id, orgId })
          if (!r.deletedCount) {
            return handleCORS(NextResponse.json({ error: "Assignment not found." }, { status: 404 }))
          }
          return handleCORS(NextResponse.json({ deleted: true }))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('Assignments error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Assignments request failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Automated Practice Assignment Rules (Sprint 88 — Phase 5).
    // Managers define rules that auto-generate assignments when coaching data
    // matches conditions: skill drops below threshold, inactivity exceeds days,
    // or overall score falls below a floor. Rules run when GET /api/admin/assignment-rules/evaluate
    // is called (can be triggered from the dashboard or on a schedule).
    //   Manager: GET/POST/PUT/DELETE /api/admin/assignment-rules
    //   Manager: POST /api/admin/assignment-rules/evaluate (run rules now)
    // Auto-generated assignments land in the existing assignments collection
    // with an autoRuleId field linking back to the rule that created them.
    // ---------------------------------------------------------------------
    if (route === '/admin/assignment-rules' || route === '/admin/assignment-rules/evaluate') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        if (authedUser.role !== 'manager') return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: "Unable to determine organization" }, { status: 400 }))
        const sharedOrg = authedUser.isPersonalWorkspace === true
        if (sharedOrg) return handleCORS(NextResponse.json({ error: "Assignment rules need a company email domain." }, { status: 400 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, (method === 'GET') ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)
        const rcol = db.collection('assignmentRules')

        // ---- Evaluate rules: run all active rules and create assignments ----
        if (route === '/admin/assignment-rules/evaluate' && method === 'POST') {
          const rules = await rcol.find({ orgId, enabled: true }).maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
          if (!rules.length) return handleCORS(NextResponse.json({ created: 0, evaluated: 0, details: [] }))

          const now = Date.now()
          const range = 90 // evaluate last 90 days of sessions
          const cutoff = new Date(now - range * 86400000).toISOString()
          const sessions = await db.collection('sessions')
            .find({ orgId, createdAt: { $gte: cutoff } }, { projection: { userEmail: 1, persona: 1, finalScore: 1, dimensions: 1, createdAt: 1 } })
            .limit(50000).maxTimeMS(HEAVY_QUERY_TIMEOUT_MS).toArray()

          const knownReps = [...new Set(sessions.map(s => String(s.userEmail || '').toLowerCase()).filter(Boolean))]
          const byEmail = {}
          for (const s of sessions) {
            const e = String(s.userEmail || '').toLowerCase()
            if (e) (byEmail[e] = byEmail[e] || []).push(s)
          }

          // Existing auto-assignments still open (to avoid duplicates)
          const acol = db.collection('assignments')
          const existingAuto = await acol.find({ orgId, autoRuleId: { $exists: true } }).maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
          const autoKey = (ruleId, repEmail) => `${ruleId}::${repEmail}`
          const existingKeys = new Set(existingAuto.map(a => {
            const targets = a.assignees?.length ? a.assignees : knownReps
            return targets.map(t => autoKey(a.autoRuleId, t))
          }).flat())

          const orgCriteria = getCriteriaForOrg(orgId)
          const DIMENSION_KEYS = orgCriteria.map(c => c.key)
          const created = []

          for (const rule of rules) {
            // Determine which reps to check
            const repsToCheck = rule.targetReps?.length ? rule.targetReps : knownReps

            for (const repEmail of repsToCheck) {
              const repSessions = byEmail[repEmail] || []
              if (!repSessions.length && rule.triggerType !== 'inactivity') continue

              // Skip if assignment already exists for this rule+rep
              if (existingKeys.has(autoKey(rule.id, repEmail))) continue

              let shouldTrigger = false
              let triggerReason = ''

              if (rule.triggerType === 'skill_below') {
                // Trigger if rep's avg score in a specific dimension is below threshold
                const dim = rule.triggerDimension
                if (dim && DIMENSION_KEYS.includes(dim)) {
                  const scores = repSessions
                    .map(s => s.dimensions?.[dim])
                    .filter(v => typeof v === 'number')
                  if (scores.length >= 2) {
                    const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
                    if (avg < (rule.triggerThreshold || 60)) {
                      shouldTrigger = true
                      const dimName = orgCriteria.find(c => c.key === dim)?.name || dim
                      triggerReason = `${dimName} avg is ${avg} (below ${rule.triggerThreshold || 60})`
                    }
                  }
                }
              } else if (rule.triggerType === 'overall_below') {
                // Trigger if rep's overall avg score is below threshold
                const scores = repSessions
                  .map(s => Number(s.finalScore) || 0)
                  .filter(v => v > 0)
                if (scores.length >= 2) {
                  const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
                  if (avg < (rule.triggerThreshold || 50)) {
                    shouldTrigger = true
                    triggerReason = `Overall avg is ${avg} (below ${rule.triggerThreshold || 50})`
                  }
                }
              } else if (rule.triggerType === 'inactivity') {
                // Trigger if rep hasn't practiced in N days
                const inactiveDays = rule.triggerThreshold || 14
                const lastSession = repSessions.sort((a, b) => b.createdAt?.localeCompare?.(a.createdAt) || 0)[0]
                const daysSince = lastSession
                  ? Math.floor((now - Date.parse(lastSession.createdAt)) / 86400000)
                  : 999
                if (daysSince >= inactiveDays) {
                  shouldTrigger = true
                  triggerReason = lastSession
                    ? `Inactive for ${daysSince} days (threshold: ${inactiveDays})`
                    : `No practice sessions found`
                }
              } else if (rule.triggerType === 'regression') {
                // Trigger if rep's recent scores (last 5) are lower than their earlier scores
                const sorted = [...repSessions].sort((a, b) => a.createdAt?.localeCompare?.(b.createdAt) || 0)
                if (sorted.length >= 6) {
                  const recent5 = sorted.slice(-5).map(s => Number(s.finalScore) || 0)
                  const earlier = sorted.slice(0, -5).map(s => Number(s.finalScore) || 0)
                  const recentAvg = recent5.reduce((a, b) => a + b, 0) / recent5.length
                  const earlierAvg = earlier.reduce((a, b) => a + b, 0) / earlier.length
                  const drop = Math.round(earlierAvg - recentAvg)
                  if (drop >= (rule.triggerThreshold || 10)) {
                    shouldTrigger = true
                    triggerReason = `Score dropped ${drop} points (${Math.round(earlierAvg)} → ${Math.round(recentAvg)})`
                  }
                }
              }

              if (shouldTrigger) {
                // Calculate due date: rule.dueDaysFromNow days from now
                const dueDays = rule.dueDaysFromNow || 7
                const dueDate = new Date(now + dueDays * 86400000).toISOString().split('T')[0]

                const assignment = {
                  id: uuidv4(),
                  orgId,
                  autoRuleId: rule.id,
                  autoRuleName: rule.name,
                  triggerReason,
                  createdBy: `auto:${rule.name}`,
                  createdAt: new Date(now).toISOString(),
                  title: rule.assignmentTitle || `Auto: ${rule.name}`,
                  persona: rule.assignmentPersona || 'sandra',
                  focus: rule.assignmentFocus || null,
                  note: `Auto-assigned: ${triggerReason}`,
                  dueDate,
                  minScore: rule.assignmentMinScore || null,
                  assignees: [repEmail],
                }
                await dbMutate('assignments', 'insertOne', assignment)
                created.push({ repEmail, ruleName: rule.name, reason: triggerReason, assignmentId: assignment.id })
                existingKeys.add(autoKey(rule.id, repEmail))
                // Emit assignment.created for auto-generated assignments.
                emitWebhookEvent(authedUser.workspaceId, buildAssignmentCreatedPayload(assignment)).catch(() => {})
              }
            }
          }

          console.log(`[assignment-rules] evaluated ${rules.length} rules, created ${created.length} assignments for org=${orgId}`)
          return handleCORS(NextResponse.json({ evaluated: rules.length, created: created.length, details: created }))
        }

        // ---- CRUD for rules ----
        if (method === 'GET') {
          const rules = await rcol.find({ orgId }).sort({ createdAt: -1 }).limit(50).maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
          // Count how many auto-assignments each rule has generated
          const acol = db.collection('assignments')
          const enriched = []
          for (const r of rules) {
            const autoCount = await acol.countDocuments({ orgId, autoRuleId: r.id }, { maxTimeMS: DEFAULT_QUERY_TIMEOUT_MS })
            enriched.push({
              id: r.id, name: r.name, enabled: r.enabled,
              triggerType: r.triggerType, triggerDimension: r.triggerDimension, triggerThreshold: r.triggerThreshold,
              targetReps: r.targetReps || [],
              assignmentTitle: r.assignmentTitle, assignmentPersona: r.assignmentPersona,
              assignmentFocus: r.assignmentFocus, assignmentMinScore: r.assignmentMinScore,
              dueDaysFromNow: r.dueDaysFromNow || 7,
              createdAt: r.createdAt, createdBy: r.createdBy,
              autoAssignmentsCreated: autoCount,
            })
          }
          return handleCORS(NextResponse.json({ rules: enriched }))
        }

        if (method === 'POST') {
          const body = sanitizeObject(await request.json())
          const name = String(body.name || '').trim().slice(0, 100)
          if (!name) return handleCORS(NextResponse.json({ error: 'Rule needs a name.' }, { status: 400 }))
          const validTriggers = ['skill_below', 'overall_below', 'inactivity', 'regression']
          if (!validTriggers.includes(body.triggerType)) {
            return handleCORS(NextResponse.json({ error: `triggerType must be one of: ${validTriggers.join(', ')}` }, { status: 400 }))
          }
          if (body.triggerType === 'skill_below') {
            const validDims = getCriteriaForOrg(orgId).map(c => c.key)
            if (!validDims.includes(body.triggerDimension)) {
              return handleCORS(NextResponse.json({ error: `triggerDimension must be one of: ${validDims.join(', ')}` }, { status: 400 }))
            }
          }
          const threshold = Number(body.triggerThreshold)
          if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100) {
            return handleCORS(NextResponse.json({ error: 'triggerThreshold must be 1-100.' }, { status: 400 }))
          }
          if (!ASSIGNMENT_PERSONAS.includes(body.assignmentPersona)) {
            return handleCORS(NextResponse.json({ error: 'Choose a valid buyer persona.' }, { status: 400 }))
          }
          const count = await rcol.countDocuments({ orgId }, { maxTimeMS: DEFAULT_QUERY_TIMEOUT_MS })
          if (count >= 20) return handleCORS(NextResponse.json({ error: 'Max 20 rules per org.' }, { status: 409 }))

          const targetReps = Array.isArray(body.targetReps)
            ? body.targetReps.filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 100)
            : []

          const doc = {
            id: uuidv4(),
            orgId,
            name,
            enabled: body.enabled !== false,
            triggerType: body.triggerType,
            triggerDimension: body.triggerDimension || null,
            triggerThreshold: Math.round(threshold),
            targetReps,
            assignmentTitle: String(body.assignmentTitle || `Practice: ${name}`).trim().slice(0, 120),
            assignmentPersona: body.assignmentPersona,
            assignmentFocus: String(body.assignmentFocus || '').trim().slice(0, 60) || null,
            assignmentMinScore: body.assignmentMinScore ? Math.min(100, Math.max(1, Math.round(Number(body.assignmentMinScore)))) : null,
            dueDaysFromNow: Math.min(90, Math.max(1, Math.round(Number(body.dueDaysFromNow) || 7))),
            createdAt: new Date().toISOString(),
            createdBy: authedUser.email,
          }
          await dbMutate('assignmentRules', 'insertOne', doc)
          console.log(`[assignment-rules] created rule "${name}" org=${orgId}`)
          return handleCORS(NextResponse.json({ id: doc.id }))
        }

        if (method === 'PUT') {
          const body = sanitizeObject(await request.json())
          const id = body.id || sanitize(new URL(request.url).searchParams.get('id'))
          if (!id) return handleCORS(NextResponse.json({ error: 'Rule id required.' }, { status: 400 }))
          const existing = await rcol.findOne({ id, orgId })
          if (!existing) return handleCORS(NextResponse.json({ error: 'Rule not found.' }, { status: 404 }))
          const updates = {}
          if (body.enabled !== undefined) updates.enabled = !!body.enabled
          if (body.name) updates.name = String(body.name).trim().slice(0, 100)
          if (body.triggerThreshold !== undefined) {
            const t = Number(body.triggerThreshold)
            if (Number.isFinite(t) && t >= 1 && t <= 100) updates.triggerThreshold = Math.round(t)
          }
          if (body.assignmentPersona && ASSIGNMENT_PERSONAS.includes(body.assignmentPersona)) updates.assignmentPersona = body.assignmentPersona
          if (body.dueDaysFromNow !== undefined) updates.dueDaysFromNow = Math.min(90, Math.max(1, Math.round(Number(body.dueDaysFromNow) || 7)))
          if (Object.keys(updates).length) {
            await dbMutate('assignmentRules', 'updateOne', { id, orgId }, { $set: updates })
          }
          return handleCORS(NextResponse.json({ updated: true }))
        }

        if (method === 'DELETE') {
          const id = sanitize(new URL(request.url).searchParams.get('id')) || ''
          const r = await dbMutate('assignmentRules', 'deleteOne', { id, orgId })
          if (!r.deletedCount) return handleCORS(NextResponse.json({ error: 'Rule not found.' }, { status: 404 }))
          return handleCORS(NextResponse.json({ deleted: true }))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('Assignment rules error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Assignment rules request failed." }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // LMS / SCORM integration (Sprint 90). SCORM 1.2 package export, xAPI
    // statements for session data, and LMS configuration storage.
    // ---------------------------------------------------------------------
    if (route === '/admin/lms/scorm-package' || route === '/admin/lms/xapi-statements' || route === '/admin/lms/config') {
      try {
        const user = await getAuthedUser()
        if (!user) return handleCORS(NextResponse.json({ error: 'Auth required' }, { status: 401 }))
        const orgId = user.orgId || user.publicMetadata?.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: 'Org required' }, { status: 403 }))
        if (user.role !== 'manager' && user.role !== 'admin') {
          return handleCORS(NextResponse.json({ error: 'Manager role required' }, { status: 403 }))
        }
        const db = await getDb()
        const rl = await enforceRateLimit(request, db, `lms:${user.id}`, 'admin')
        if (rl) return handleCORS(rl)

        // ----- SCORM 1.2 package download -----
        if (route === '/admin/lms/scorm-package' && method === 'GET') {
          const JSZip = require('jszip')
          const zip = new JSZip()

          // Fetch org sessions for the package metadata
          const sessions = await db.collection('sessions')
            .find({ orgId, finalScore: { $exists: true } })
            .sort({ createdAt: -1 })
            .limit(100)
            .project({ persona: 1, finalScore: 1, dimensions: 1, createdAt: 1, userEmail: 1 })
            .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()

          const orgName = orgId.replace(/[^a-zA-Z0-9]/g, '_')
          const packageId = `repready_${orgName}_${Date.now()}`

          // imsmanifest.xml — SCORM 1.2 compliant
          const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="${packageId}" version="1.0"
  xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.imsproject.org/xsd/imscp_rootv1p1p2 imscp_rootv1p1p2.xsd
    http://www.adlnet.org/xsd/adlcp_rootv1p2 adlcp_rootv1p2.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="repready_org">
    <organization identifier="repready_org">
      <title>RepReady Sales Practice</title>
      <item identifier="item_1" identifierref="res_1">
        <title>RepReady Practice Session</title>
        <adlcp:masteryscore>70</adlcp:masteryscore>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="res_1" type="webcontent" adlcp:scormtype="sco" href="index.html">
      <file href="index.html"/>
    </resource>
  </resources>
</manifest>`

          // index.html — SCORM 1.2 launcher that communicates with LMS
          const launcherHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>RepReady Practice Session</title>
  <style>
    body { font-family: Inter, system-ui, sans-serif; background: #0a0a0f; color: #e0e0e0; margin: 0; padding: 40px; }
    .container { max-width: 800px; margin: 0 auto; }
    h1 { color: #5e6ad2; font-size: 24px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin: 24px 0; }
    .stat-card { background: #141420; border: 1px solid #1e1e30; border-radius: 8px; padding: 16px; }
    .stat-label { font-size: 11px; color: #888; text-transform: uppercase; letter-spacing: 0.1em; }
    .stat-value { font-size: 28px; font-weight: 700; color: #5e6ad2; margin-top: 4px; }
    .session-list { margin-top: 24px; }
    .session-row { background: #141420; border: 1px solid #1e1e30; border-radius: 6px; padding: 12px 16px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; }
    .score { font-weight: 700; }
    .score.high { color: #4ade80; }
    .score.mid { color: #f5a623; }
    .score.low { color: #e84545; }
    .btn { background: #5e6ad2; color: #0a0a0f; border: none; padding: 10px 24px; border-radius: 6px; font-weight: 600; cursor: pointer; margin-top: 16px; }
    .btn:hover { background: #00b0c8; }
  </style>
</head>
<body>
  <div class="container">
    <h1>RepReady — Sales Practice Results</h1>
    <div class="stats">
      <div class="stat-card">
        <div class="stat-label">Total Sessions</div>
        <div class="stat-value" id="totalSessions">${sessions.length}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Avg Score</div>
        <div class="stat-value" id="avgScore">${sessions.length ? Math.round(sessions.reduce((s, x) => s + (x.finalScore || 0), 0) / sessions.length) : 0}%</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Reps Practiced</div>
        <div class="stat-value">${new Set(sessions.map(s => s.userEmail)).size}</div>
      </div>
    </div>
    <div class="session-list">
      <h2 style="color:#ffd700;font-size:14px;letter-spacing:0.1em;">RECENT SESSIONS</h2>
      ${sessions.slice(0, 20).map(s => {
        const score = s.finalScore || 0
        const cls = score >= 80 ? 'high' : score >= 60 ? 'mid' : 'low'
        const date = s.createdAt ? new Date(s.createdAt).toLocaleDateString() : 'N/A'
        return `<div class="session-row"><span>${s.userEmail || 'Unknown'} — ${s.persona || 'practice'}</span><span class="score ${cls}">${score}%</span><span style="color:#666;font-size:12px;">${date}</span></div>`
      }).join('\n      ')}
    </div>
    <button class="btn" onclick="completeSCO()">Mark Complete</button>
  </div>
  <script>
    var API = null;
    function findAPI(win) {
      var tries = 0;
      while (win && !win.API && tries < 10) { win = win.parent; tries++; }
      if (win && win.API) return win.API;
      if (window.opener) {
        tries = 0; win = window.opener;
        while (win && !win.API && tries < 10) { win = win.parent; tries++; }
        if (win && win.API) return win.API;
      }
      return null;
    }
    function initSCO() {
      API = findAPI(window);
      if (API) {
        API.LMSInitialize('');
        API.LMSSetValue('cmi.core.lesson_status', 'incomplete');
        API.LMSSetValue('cmi.core.score.raw', '${sessions.length ? Math.round(sessions.reduce((s, x) => s + (x.finalScore || 0), 0) / sessions.length) : 0}');
        API.LMSSetValue('cmi.core.score.min', '0');
        API.LMSSetValue('cmi.core.score.max', '100');
        API.LMSCommit('');
      }
    }
    function completeSCO() {
      if (API) {
        API.LMSSetValue('cmi.core.lesson_status', 'completed');
        API.LMSSetValue('cmi.core.exit', 'suspend');
        API.LMSCommit('');
        API.LMSFinish('');
      }
      document.querySelector('.btn').textContent = 'Completed ✓';
      document.querySelector('.btn').style.background = '#4ade80';
    }
    initSCO();
  </script>
</body>
</html>`

          zip.file('imsmanifest.xml', manifest)
          zip.file('index.html', launcherHtml)

          const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' })

          return new NextResponse(zipBuffer, {
            status: 200,
            headers: {
              'Content-Type': 'application/zip',
              'Content-Disposition': `attachment; filename="repready_scorm_${orgName}.zip"`,
              'Access-Control-Allow-Origin': '*',
            },
          })
        }

        // ----- xAPI statements -----
        if (route === '/admin/lms/xapi-statements' && method === 'GET') {
          const days = Math.min(parseInt(searchParams.get('days') || '90', 10), 365)
          const cutoff = Date.now() - days * 86400000

          const sessions = await db.collection('sessions')
            .find({
              orgId,
              createdAt: { $gte: new Date(cutoff) },
              finalScore: { $exists: true },
            })
            .sort({ createdAt: -1 })
            .limit(500)
            .project({
              userEmail: 1, persona: 1, createdAt: 1, startedAt: 1,
              finalScore: 1, dimensions: 1,
            })
            .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()

          const statements = sessions.map(s => {
            const durationMs = s.createdAt && s.startedAt
              ? new Date(s.createdAt).getTime() - new Date(s.startedAt).getTime()
              : 0
            const durationISO = durationMs > 0
              ? `PT${Math.floor(durationMs / 1000)}S`
              : undefined

            return {
              id: s._id.toString(),
              actor: {
                mbox: `mailto:${s.userEmail || 'unknown@repready.com'}`,
                name: s.userEmail || 'Unknown Rep',
                objectType: 'Agent',
              },
              verb: {
                id: 'http://adlnet.gov/expapi/verbs/completed',
                display: { 'en-US': 'completed' },
              },
              object: {
                id: `https://repready.com/practice/${s.persona || 'general'}`,
                definition: {
                  type: 'http://adlnet.gov/expapi/activities/simulation',
                  name: { 'en-US': `RepReady Practice — ${s.persona || 'General'}` },
                  description: { 'en-US': `Sales practice simulation with ${s.persona || 'AI buyer'}` },
                },
                objectType: 'Activity',
              },
              result: {
                score: {
                  scaled: (s.finalScore || 0) / 100,
                  raw: s.finalScore || 0,
                  min: 0,
                  max: 100,
                },
                success: (s.finalScore || 0) >= 70,
                completion: true,
                ...(durationISO && { duration: durationISO }),
              },
              timestamp: s.createdAt ? new Date(s.createdAt).toISOString() : new Date().toISOString(),
              stored: new Date().toISOString(),
              context: {
                platform: 'RepReady',
                extensions: {
                  'https://repready.com/xapi/scores': s.dimensions || {},
                },
              },
            }
          })

          return handleCORS(NextResponse.json({
            statements,
            count: statements.length,
            days,
          }))
        }

        // ----- LMS config -----
        if (route === '/admin/lms/config') {
          const col = db.collection('lmsConfig')

          if (method === 'GET') {
            const config = await col.findOne({ orgId })
            return handleCORS(NextResponse.json({
              config: config ? {
                xapiEndpoint: config.xapiEndpoint || '',
                xapiKey: config.xapiKey ? '••••' + config.xapiKey.slice(-4) : '',
                xapiEnabled: config.xapiEnabled || false,
                lmsName: config.lmsName || '',
                autoSync: config.autoSync || false,
                updatedAt: config.updatedAt,
              } : null,
            }))
          }

          if (method === 'POST') {
            const body = sanitizeObject(await request.json())
            const { xapiEndpoint, xapiKey, xapiEnabled, lmsName, autoSync } = body

            // Validate endpoint URL if provided
            if (xapiEndpoint && typeof xapiEndpoint === 'string') {
              try { new URL(xapiEndpoint) }
              catch { return handleCORS(NextResponse.json({ error: 'Invalid xAPI endpoint URL' }, { status: 400 })) }
              if (xapiEndpoint.length > 500) {
                return handleCORS(NextResponse.json({ error: 'Endpoint URL too long' }, { status: 400 }))
              }
            }
            if (xapiKey && typeof xapiKey === 'string' && xapiKey.length > 500) {
              return handleCORS(NextResponse.json({ error: 'API key too long' }, { status: 400 }))
            }
            if (lmsName && typeof lmsName === 'string' && lmsName.length > 100) {
              return handleCORS(NextResponse.json({ error: 'LMS name too long' }, { status: 400 }))
            }

            const update = {
              orgId,
              updatedAt: new Date(),
              updatedBy: user.id,
            }
            if (xapiEndpoint !== undefined) update.xapiEndpoint = xapiEndpoint || ''
            if (xapiKey !== undefined && xapiKey !== '••••' + (xapiKey || '').slice(-4)) {
              update.xapiKey = xapiKey || ''
            }
            if (xapiEnabled !== undefined) update.xapiEnabled = !!xapiEnabled
            if (lmsName !== undefined) update.lmsName = lmsName || ''
            if (autoSync !== undefined) update.autoSync = !!autoSync

            await dbMutate('lmsConfig', 'updateOne',
              { orgId },
              { $set: update },
              { upsert: true }
            )

            await insertAuditLog(null, 'lms.config_updated', {
              email: user.email, orgId, ip: getCallerIp(request)
            }, { lmsName: lmsName || undefined })

            return handleCORS(NextResponse.json({ saved: true }))
          }

          return handleCORS(NextResponse.json({ error: 'Method not allowed' }, { status: 405 }))
        }

        return handleCORS(NextResponse.json({ error: 'Not found' }, { status: 404 }))
      } catch (error) {
        console.error('LMS integration error:', error?.message)
        return handleCORS(NextResponse.json({ error: 'LMS request failed.' }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Enterprise: Audit Logs + Org Settings + SSO Config (Sprint 90)
    //   Manager/admin: GET /api/admin/audit-logs       — query audit trail
    //   Manager/admin: GET /api/admin/org-settings      — read org config
    //   Manager/admin: POST /api/admin/org-settings     — update org config
    //   Manager/admin: GET /api/admin/sso-config        — read SSO settings
    //   Manager/admin: POST /api/admin/sso-config       — update SSO settings
    // All manager-only, scoped to the caller's own org. Audit logs are
    // immutable — no delete endpoint.
    // ---------------------------------------------------------------------
    if (route === '/admin/audit-logs' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (authedUser.role !== 'manager') return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        if (authedUser.isPersonalWorkspace) {
          return handleCORS(NextResponse.json({ error: 'Organization admin controls require a company organization.' }, { status: 400 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: 'Unable to determine organization' }, { status: 400 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminRead')
        if (rlRes) return handleCORS(rlRes)

        const url = new URL(request.url)
        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10))
        const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10)))
        const actionFilter = sanitize(url.searchParams.get('action')) || null
        const days = Math.min(365, Math.max(1, parseInt(url.searchParams.get('days') || '90', 10)))

        const since = new Date(Date.now() - days * 86400000).toISOString()
        const query = { orgId, createdAt: { $gte: since } }
        if (actionFilter) query.action = actionFilter

        const [logs, total] = await Promise.all([
          db.collection('auditLogs')
            .find(query)
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray(),
          db.collection('auditLogs').countDocuments(query, { maxTimeMS: DEFAULT_QUERY_TIMEOUT_MS })
        ])

        return handleCORS(NextResponse.json({
          logs,
          pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
        }))
      } catch (error) {
        console.error('Audit logs GET error:', error)
        return handleCORS(NextResponse.json({ error: 'Failed to load audit logs.' }, { status: 500 }))
      }
    }

    // GET /api/admin/audit-logs/export — download audit logs as CSV or JSON
    // Manager-only, org-scoped, capped at 10 000 rows.
    // CSV cells are sanitised against formula injection (leading =, +, -, @, |).
    if (route === '/admin/audit-logs/export' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (authedUser.role !== 'manager') return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        if (authedUser.isPersonalWorkspace) {
          return handleCORS(NextResponse.json({ error: 'Organization admin controls require a company organization.' }, { status: 400 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: 'Unable to determine organization' }, { status: 400 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminRead')
        if (rlRes) return handleCORS(rlRes)

        const url = new URL(request.url)
        const format = (url.searchParams.get('format') || 'csv').toLowerCase()
        if (format !== 'csv' && format !== 'json') {
          return handleCORS(NextResponse.json({ error: 'format must be csv or json' }, { status: 400 }))
        }
        const days = Math.min(730, Math.max(1, parseInt(url.searchParams.get('days') || '90', 10)))
        const maxRows = Math.min(10000, Math.max(1, parseInt(url.searchParams.get('limit') || '10000', 10)))
        const actionFilter = sanitize(url.searchParams.get('action')) || null

        const since = new Date(Date.now() - days * 86400000).toISOString()
        const query = { orgId, createdAt: { $gte: since } }
        if (actionFilter) query.action = actionFilter

        const logs = await db.collection('auditLogs')
          .find(query)
          .sort({ createdAt: -1 })
          .limit(maxRows)
          .maxTimeMS(HEAVY_QUERY_TIMEOUT_MS)
          .toArray()

        if (format === 'json') {
          await insertAuditLog(db, 'audit_logs.exported', {
            email: authedUser.email, orgId, ip: getCallerIp(request),
          }, { format, days, rows: logs.length })
          const body = JSON.stringify({ exported: new Date().toISOString(), count: logs.length, logs }, null, 2)
          return handleCORS(new NextResponse(body, {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Content-Disposition': `attachment; filename="audit-logs-${orgId.slice(0,8)}-${new Date().toISOString().slice(0,10)}.json"`,
            },
          }))
        }

        // CSV export with formula-injection protection
        const escapeCsvCell = (val) => {
          if (val == null) return ''
          let s = String(val)
          // Neutralise formula-injection characters at the start of a cell
          if (/^[=+\-@|]/.test(s)) s = "'" + s
          // Standard CSV escaping: quote if it contains comma, newline, or double-quote
          if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'
          return s
        }

        const csvHeaders = ['timestamp', 'action', 'actor', 'ip', 'details']
        const csvRows = [csvHeaders.join(',')]
        for (const log of logs) {
          csvRows.push([
            escapeCsvCell(log.createdAt),
            escapeCsvCell(log.action),
            escapeCsvCell(log.actorEmail),
            escapeCsvCell(log.ip),
            escapeCsvCell(JSON.stringify(log.details || {})),
          ].join(','))
        }

        const csvBody = csvRows.join('\n')

        // Best-effort audit entry for the export itself
        await insertAuditLog(db, 'audit_logs.exported', {
          email: authedUser.email, orgId, ip: getCallerIp(request),
        }, { format, days, rows: logs.length })

        return handleCORS(new NextResponse(csvBody, {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="audit-logs-${orgId.slice(0,8)}-${new Date().toISOString().slice(0,10)}.csv"`,
          },
        }))
      } catch (error) {
        console.error('Audit logs export error:', error)
        return handleCORS(NextResponse.json({ error: 'Failed to export audit logs.' }, { status: 500 }))
      }
    }

    // GET/POST /api/admin/org-settings — org-level configuration
    if (route === '/admin/org-settings') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (authedUser.role !== 'manager') return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        if (authedUser.isPersonalWorkspace) {
          return handleCORS(NextResponse.json({ error: 'Organization admin controls require a company organization.' }, { status: 400 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: 'Unable to determine organization' }, { status: 400 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, method === 'GET' ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)

        if (method === 'GET') {
          const doc = await dbQuery('orgSettings', { _id: orgId }, { one: true, label: 'orgSettings.get' })
          return handleCORS(NextResponse.json({
            orgId,
            orgName: doc?.orgName || orgId,
            practiceRequirements: doc?.practiceRequirements || { minSessionsPerWeek: 0, minScore: 0 },
            features: {
              benchmarksEnabled: true, coachingEnabled: true, correlationEnabled: true,
              assignmentsEnabled: true, lmsEnabled: true, scoreOnlyMode: false,
              ...(doc?.features || {}),
            },
            dataRetention: {
              sessionsRetentionDays: 365,
              realCallsRetentionDays: 365,
              ...(doc?.dataRetention || {}),
            },
            createdAt: doc?.createdAt || null,
            updatedAt: doc?.updatedAt || null,
          }))
        }

        if (method === 'POST') {
          const body = sanitizeObject(await request.json())
          const update = { updatedAt: new Date().toISOString(), updatedBy: authedUser.email }

          if (body.orgName !== undefined) {
            const name = typeof body.orgName === 'string' ? body.orgName.trim().slice(0, 100) : ''
            if (name) update.orgName = name
          }
          if (body.practiceRequirements && typeof body.practiceRequirements === 'object') {
            const pr = body.practiceRequirements
            update.practiceRequirements = {
              minSessionsPerWeek: Math.max(0, Math.min(20, parseInt(pr.minSessionsPerWeek, 10) || 0)),
              minScore: Math.max(0, Math.min(100, parseInt(pr.minScore, 10) || 0)),
            }
          }
          if (body.features && typeof body.features === 'object') {
            update.features = {
              benchmarksEnabled: body.features.benchmarksEnabled !== false,
              coachingEnabled: body.features.coachingEnabled !== false,
              correlationEnabled: body.features.correlationEnabled !== false,
              assignmentsEnabled: body.features.assignmentsEnabled !== false,
              lmsEnabled: body.features.lmsEnabled !== false,
              scoreOnlyMode: body.features.scoreOnlyMode === true,
            }
          }
          if (body.dataRetention && typeof body.dataRetention === 'object') {
            const dr = body.dataRetention
            const clamp = (v) => {
              const n = parseInt(v, 10)
              if (Number.isNaN(n) || n < 30) return 30
              if (n > 1095) return 1095
              return n
            }
            update.dataRetention = {
              sessionsRetentionDays: clamp(dr.sessionsRetentionDays),
              realCallsRetentionDays: clamp(dr.realCallsRetentionDays),
            }
          }

          // orgSettings scope key is _id — filter { _id: orgId } satisfies it
          await dbMutate('orgSettings', 'updateOne', { _id: orgId }, { $set: update, $setOnInsert: { createdAt: new Date().toISOString() } }, { upsert: true })
          await insertAuditLog(null, 'org.settings_updated', {
            email: authedUser.email, orgId, ip: getCallerIp(request)
          }, { fields: Object.keys(update).filter(k => k !== 'updatedAt' && k !== 'updatedBy') })

          const doc = await dbQuery('orgSettings', { _id: orgId }, { one: true, label: 'orgSettings.afterUpdate' })
          return handleCORS(NextResponse.json({
            orgId,
            orgName: doc?.orgName || orgId,
            practiceRequirements: doc?.practiceRequirements || {},
            features: doc?.features || {},
            dataRetention: doc?.dataRetention || { sessionsRetentionDays: 365, realCallsRetentionDays: 365 },
            updatedAt: doc?.updatedAt,
          }))
        }

        return handleCORS(NextResponse.json({ error: 'Method not allowed' }, { status: 405 }))
      } catch (error) {
        console.error('Org settings error:', error)
        return handleCORS(NextResponse.json({ error: 'Failed to process org settings.' }, { status: 500 }))
      }
    }

    // POST /api/admin/enforce-retention — trigger data retention purge for the org
    // Manager-only. Deletes sessions and realCalls older than the org's configured
    // retention period. Vercel Hobby has no cron, so this is admin-triggered.
    if (route === '/admin/enforce-retention' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (authedUser.role !== 'manager') return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        if (authedUser.isPersonalWorkspace) {
          return handleCORS(NextResponse.json({ error: 'Retention enforcement requires a company organization.' }, { status: 400 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: 'Unable to determine organization' }, { status: 400 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, 'adminWrite')
        if (rlRes) return handleCORS(rlRes)

        // Read org retention config (defaults: 365 days each)
        const orgDoc = await dbQuery('orgSettings', { _id: orgId }, { one: true, label: 'orgSettings.retention' })
        const sessionsRetentionDays = orgDoc?.dataRetention?.sessionsRetentionDays || 365
        const realCallsRetentionDays = orgDoc?.dataRetention?.realCallsRetentionDays || 365

        const now = new Date()
        const sessionsCutoff = new Date(now)
        sessionsCutoff.setDate(sessionsCutoff.getDate() - sessionsRetentionDays)
        const realCallsCutoff = new Date(now)
        realCallsCutoff.setDate(realCallsCutoff.getDate() - realCallsRetentionDays)

        // Parse dryRun from query or body
        const url = new URL(request.url)
        const dryRun = url.searchParams.get('dryRun') === 'true'

        const results = {}

        if (dryRun) {
          // Count without deleting
          const sessionsCount = await dbQuery('sessions',
            { orgId, createdAt: { $lt: sessionsCutoff.toISOString() } },
            { count: true, label: 'retention.sessions.dryRun' })
          // skipScopeCheck: realCalls primary scope is userEmail, but org retention purges by verified orgId
          const realCallsCount = await dbQuery('realCalls',
            { orgId, createdAt: { $lt: realCallsCutoff.toISOString() } },
            { count: true, skipScopeCheck: true, label: 'retention.realCalls.dryRun' })
          results.sessions = { wouldDelete: sessionsCount, cutoff: sessionsCutoff.toISOString() }
          results.realCalls = { wouldDelete: realCallsCount, cutoff: realCallsCutoff.toISOString() }
        } else {
          // Delete records older than retention period
          const sessionsDeleted = await dbMutate('sessions', 'deleteMany',
            { orgId, createdAt: { $lt: sessionsCutoff.toISOString() } })
          const realCallsDeleted = await dbMutate('realCalls', 'deleteMany',
            { orgId, createdAt: { $lt: realCallsCutoff.toISOString() } },
            null, { skipScopeCheck: true })
          results.sessions = { deleted: sessionsDeleted?.deletedCount || 0, cutoff: sessionsCutoff.toISOString() }
          results.realCalls = { deleted: realCallsDeleted?.deletedCount || 0, cutoff: realCallsCutoff.toISOString() }

          // Audit log
          await insertAuditLog(null, 'org.retention_enforced', {
            email: authedUser.email, orgId, ip: getCallerIp(request),
          }, {
            sessionsDeleted: results.sessions.deleted,
            realCallsDeleted: results.realCalls.deleted,
            sessionsRetentionDays,
            realCallsRetentionDays,
          })
        }

        return handleCORS(NextResponse.json({
          orgId,
          dryRun,
          retentionConfig: { sessionsRetentionDays, realCallsRetentionDays },
          results,
          enforcedAt: now.toISOString(),
        }))
      } catch (error) {
        console.error('Enforce retention error:', error)
        return handleCORS(NextResponse.json({ error: 'Failed to enforce retention.' }, { status: 500 }))
      }
    }

    // GET/POST /api/admin/sso-config — SSO/auth policy configuration
    // Clerk handles actual SAML/OIDC SSO — this stores org-level auth preferences
    // (enforcement mode, allowed domains, session policies).
    if (route === '/admin/sso-config') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) return handleCORS(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
        if (authedUser.role !== 'manager') return handleCORS(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
        if (authedUser.isPersonalWorkspace) {
          return handleCORS(NextResponse.json({ error: 'Organization admin controls require a company organization.' }, { status: 400 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json({ error: 'Unable to determine organization' }, { status: 400 }))
        const db = await getDb()
        const rlRes = await enforceRateLimit(request, db, authedUser.email, method === 'GET' ? 'adminRead' : 'adminWrite')
        if (rlRes) return handleCORS(rlRes)

        if (method === 'GET') {
          const doc = await dbQuery('ssoConfig', { _id: orgId }, { one: true, label: 'ssoConfig.get' })
          return handleCORS(NextResponse.json({
            orgId,
            ssoEnabled: doc?.ssoEnabled || false,
            ssoProvider: doc?.ssoProvider || '',
            ssoEnforced: doc?.ssoEnforced || false,
            allowedDomains: doc?.allowedDomains || [orgId],
            sessionMaxHours: doc?.sessionMaxHours || 24,
            mfaRequired: doc?.mfaRequired || false,
            updatedAt: doc?.updatedAt || null,
          }))
        }

        if (method === 'POST') {
          const body = sanitizeObject(await request.json())
          const update = { updatedAt: new Date().toISOString(), updatedBy: authedUser.email }

          if (body.ssoEnabled !== undefined) update.ssoEnabled = !!body.ssoEnabled
          if (body.ssoProvider !== undefined) {
            const p = typeof body.ssoProvider === 'string' ? body.ssoProvider.trim().slice(0, 50) : ''
            update.ssoProvider = p
          }
          if (body.ssoEnforced !== undefined) update.ssoEnforced = !!body.ssoEnforced
          if (Array.isArray(body.allowedDomains)) {
            update.allowedDomains = body.allowedDomains
              .filter(d => typeof d === 'string' && d.trim())
              .map(d => d.trim().toLowerCase().slice(0, 100))
              .slice(0, 10)
          }
          if (body.sessionMaxHours !== undefined) {
            update.sessionMaxHours = Math.max(1, Math.min(720, parseInt(body.sessionMaxHours, 10) || 24))
          }
          if (body.mfaRequired !== undefined) update.mfaRequired = !!body.mfaRequired

          // ssoConfig scope key is _id — filter { _id: orgId } satisfies it
          await dbMutate('ssoConfig', 'updateOne', { _id: orgId }, { $set: update, $setOnInsert: { createdAt: new Date().toISOString() } }, { upsert: true })
          await insertAuditLog(null, 'sso.config_updated', {
            email: authedUser.email, orgId, ip: getCallerIp(request)
          }, { fields: Object.keys(update).filter(k => k !== 'updatedAt' && k !== 'updatedBy') })

          const doc = await dbQuery('ssoConfig', { _id: orgId }, { one: true, label: 'ssoConfig.afterUpdate' })
          return handleCORS(NextResponse.json({
            orgId,
            ssoEnabled: doc?.ssoEnabled || false,
            ssoProvider: doc?.ssoProvider || '',
            ssoEnforced: doc?.ssoEnforced || false,
            allowedDomains: doc?.allowedDomains || [],
            sessionMaxHours: doc?.sessionMaxHours || 24,
            mfaRequired: doc?.mfaRequired || false,
            updatedAt: doc?.updatedAt,
          }))
        }

        return handleCORS(NextResponse.json({ error: 'Method not allowed' }, { status: 405 }))
      } catch (error) {
        console.error('SSO config error:', error)
        return handleCORS(NextResponse.json({ error: 'Failed to process SSO config.' }, { status: 500 }))
      }
    }

    // ---------------------------------------------------------------------
    // Custom buyer scenarios (Sprint 71). A manager describes a buyer; reps practise
    // against it through ONE generic "Custom Buyer" ElevenLabs agent that reads the
    // {{scenario_brief}} variable (the four named personas are untouched). Scoped by
    // workspaceId (company domain, or a personal workspace for free-email users).
    //   Manager / personal-workspace owner: POST /api/scenarios, DELETE /api/scenarios?id=
    //   Any member of the workspace:         GET /api/scenarios (names only),
    //                                        GET /api/scenarios/brief?id= (the brief text)
    // The brief text reaches members' browsers at call start and ElevenLabs (outside India);
    // it is never sent to Gemini scoring (scoring is unchanged).
    // ---------------------------------------------------------------------
    if (route === '/scenarios' || (route === '/scenarios/brief' && method === 'GET')) {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const workspaceId = authedUser.workspaceId
        if (!workspaceId) {
          return handleCORS(NextResponse.json(
            { error: "Unable to determine a private workspace from this account." }, { status: 400 }
          ))
        }
        const db = await getDb()
        const col = db.collection('scenarios')
        const canManage = canManageProductDocs(authedUser)

        if (route === '/scenarios/brief') {
          const id = sanitize(new URL(request.url).searchParams.get('id')) || ''
          const doc = await dbQuery('scenarios', { id, workspaceId }, { one: true, label: 'scenarios.brief' })
          // Same answer for "missing" and "someone else's" so ids cannot be probed.
          return handleCORS(NextResponse.json({ brief: doc ? buildScenarioBrief(doc) : NO_SCENARIO, found: !!doc }))
        }

        if (method === 'GET') {
          const docs = await dbQuery('scenarios', { workspaceId }, { sort: { createdAt: -1 }, limit: SCENARIO_LIMITS.maxPerWorkspace, timeoutMs: DEFAULT_QUERY_TIMEOUT_MS, label: 'scenarios.list' })
          return handleCORS(NextResponse.json({
            canManage,
            limits: SCENARIO_LIMITS,
            scenarios: docs.map((d) => ({
              id: d.id, name: d.name, buyerRole: d.buyerRole, company: d.company, personality: d.personality, difficulty: d.difficulty,
              // The manager sees the content to maintain it; reps see names only.
              ...(canManage ? { situation: d.situation, objections: d.objections, hiddenMotivation: d.hiddenMotivation } : {}),
            })),
          }))
        }

        if (!canManage) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }

        if (method === 'POST') {
          const body = sanitizeObject(await request.json())
          const checked = validateScenarioInput(body)
          if (!checked.ok) {
            return handleCORS(NextResponse.json({ error: checked.error }, { status: 400 }))
          }
          if ((await col.countDocuments({ workspaceId }, { maxTimeMS: DEFAULT_QUERY_TIMEOUT_MS })) >= SCENARIO_LIMITS.maxPerWorkspace) {
            return handleCORS(NextResponse.json({ error: `You have ${SCENARIO_LIMITS.maxPerWorkspace} scenarios. Delete one first.` }, { status: 409 }))
          }
          const doc = { id: uuidv4(), workspaceId, createdBy: authedUser.email, createdAt: new Date().toISOString(), ...checked.value }
          await dbMutate('scenarios', 'insertOne', doc)
          return handleCORS(NextResponse.json({ id: doc.id }))
        }

        if (method === 'DELETE') {
          const id = sanitize(new URL(request.url).searchParams.get('id')) || ''
          const r = await dbMutate('scenarios', 'deleteOne', { id, workspaceId })
          if (!r.deletedCount) {
            return handleCORS(NextResponse.json({ error: "Scenario not found." }, { status: 404 }))
          }
          return handleCORS(NextResponse.json({ deleted: true }))
        }

        return handleCORS(NextResponse.json({ error: "Not found" }, { status: 404 }))
      } catch (error) {
        console.error('Scenarios error:', error?.message)
        return handleCORS(NextResponse.json({ error: "Scenarios request failed." }, { status: 500 }))
      }
    }

    // Real-call upload + pasted-transcript intake - POST /api/real-calls
    // Any signed-in user (rep or manager), no plan-tier gate. Branches on the
    // request's Content-Type: multipart/form-data is an audio upload (Path A,
    // transcribed via transcribeWithDiarization()), anything else is treated
    // as a JSON pasted-transcript body (Path B, parsed via
    // parseSpeakerLabelsFromPastedText()). Both paths derive orgId the
    // standard server-side way and write a `realCalls` record before
    // returning, so both an accepted and an "unsupported" outcome are always
    // persisted, not just successes. This only produces the record and tells
    // the caller whether a speaker-confirmation step is needed next — it does
    // not do the confirmation, scoring, or GET-by-id itself (later tasks).
    if (route === '/real-calls' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const db = await getDb()
        const contentType = request.headers.get('content-type') || ''

        // ---- Path A: audio upload ----
        if (contentType.includes('multipart/form-data')) {
          const formData = await request.formData()
          const file = formData.get('audio')
          if (!file) {
            return handleCORS(NextResponse.json(
              { error: "Missing audio file (field 'audio')." }, { status: 400 }
            ))
          }
          const buffer = Buffer.from(await file.arrayBuffer())

          let transcription
          try {
            transcription = await transcribeWithDiarization(buffer, file.name)
          } catch (error) {
            console.error('Real-call transcription error:', error)
            return handleCORS(NextResponse.json(
              { error: "Transcription failed. Please try again." }, { status: 500 }
            ))
          }

          const record = {
            id: uuidv4(),
            orgId,
            workspaceId: authedUser.workspaceId,
            userEmail: authedUser.email,
            createdAt: new Date().toISOString()
          }

          if (transcription.audioDurationSeconds > MAX_REAL_CALL_DURATION_SECONDS) {
            record.status = 'unsupported'
            record.unsupportedReason = 'duration'
            await dbMutate('realCalls', 'insertOne', record)
            return handleCORS(NextResponse.json({ id: record.id, status: 'unsupported', reason: 'duration' }))
          }

          if (transcription.speakerLabels.length > 2) {
            record.status = 'unsupported'
            record.unsupportedReason = 'speaker_count'
            await dbMutate('realCalls', 'insertOne', record)
            return handleCORS(NextResponse.json({ id: record.id, status: 'unsupported', reason: 'speaker_count' }))
          }

          record.status = 'ready_for_confirmation'
          record.utterances = transcription.utterances
          record.audioDurationSeconds = transcription.audioDurationSeconds
          record.suggestedRepLabel = transcription.suggestedRepLabel
          await dbMutate('realCalls', 'insertOne', record)

          const speakers = transcription.speakerLabels.map(label => {
            const firstUtterance = transcription.utterances.find(u => u.speaker === label)
            return { label, snippet: firstUtterance ? firstUtterance.text : '' }
          })

          return handleCORS(NextResponse.json({
            id: record.id,
            status: 'ready_for_confirmation',
            speakers,
            suggestedRepLabel: transcription.suggestedRepLabel
          }))
        }

        // ---- Path B: pasted transcript (JSON) ----
        // Judgment call: pasted transcripts are exempt from MAX_REAL_CALL_DURATION_SECONDS,
        // same as before this cap dropped to 7 minutes. There's no audio here to measure, and
        // estimating spoken duration from word count is unreliable enough (speaking pace varies
        // ~110-170wpm, plus cross-talk/pauses a transcript doesn't capture) that it would reject
        // legitimate short-but-verbose pastes and pass slow-paced long ones. The duration cap's
        // real purpose is bounding the ElevenLabs speech-to-text call's cost/scope for Path A —
        // pasted text never calls that API, and scoreTranscript() already handles this length of
        // input fine for the audio-upload path, so there's no matching cost concern to bound here.
        // Pasted transcripts also have no suggestedRepLabel — there's no speaker-role detection
        // without audio, so the confirmation UI falls back to no pre-highlighted default for this path.
        const body = sanitizeObject(await request.json())
        const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : ''
        if (!transcript) {
          return handleCORS(NextResponse.json({ error: "Transcript text is required." }, { status: 400 }))
        }

        const { labels, lines } = parseSpeakerLabelsFromPastedText(transcript)

        const record = {
          id: uuidv4(),
          orgId,
          workspaceId: authedUser.workspaceId,
          userEmail: authedUser.email,
          createdAt: new Date().toISOString()
        }

        if (labels.length === 0) {
          record.status = 'unsupported'
          record.unsupportedReason = 'no_labels_detected'
          await dbMutate('realCalls', 'insertOne', record)
          return handleCORS(NextResponse.json({ id: record.id, status: 'unsupported', reason: 'no_labels_detected' }))
        }

        if (labels.length > 2) {
          record.status = 'unsupported'
          record.unsupportedReason = 'speaker_count'
          await dbMutate('realCalls', 'insertOne', record)
          return handleCORS(NextResponse.json({ id: record.id, status: 'unsupported', reason: 'speaker_count' }))
        }

        // Judgment call (flagged per the task, not silently resolved either
        // way): exactly 1 detected label means the paste never distinguishes
        // a second speaker at all, so there's no rep-vs-prospect assignment
        // to confirm — the same practical dead end as 0 labels or 3+, just a
        // different cause. Treating it as its own explicit "unsupported"
        // outcome (rather than folding it into the 2-label success path,
        // which would wrongly claim a confirmation step exists, or into the
        // "too many" rejection path, which would mislabel the actual reason)
        // keeps the client-facing `reason` honest about why. See the
        // detailed writeup in the report accompanying this change.
        if (labels.length === 1) {
          record.status = 'unsupported'
          record.unsupportedReason = 'single_speaker'
          await dbMutate('realCalls', 'insertOne', record)
          return handleCORS(NextResponse.json({ id: record.id, status: 'unsupported', reason: 'single_speaker' }))
        }

        record.status = 'ready_for_confirmation'
        record.pastedLines = lines
        await dbMutate('realCalls', 'insertOne', record)

        const speakers = labels.map(label => {
          const firstLine = lines.find(l => l.label === label)
          return { label, snippet: firstLine ? firstLine.text : '' }
        })

        return handleCORS(NextResponse.json({ id: record.id, status: 'ready_for_confirmation', speakers }))
      } catch (error) {
        console.error('Real-calls POST error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to process real call." }, { status: 500 }))
      }
    }

    // Fetch a single real-call record by id - GET /api/real-calls?id=...
    // Read-only, for the (later) client-side report page to load/reload a
    // specific record by id — not a polling endpoint, nothing async is in
    // flight by the time this is called. Scoped to the caller's own email,
    // same ownership-check pattern as POST /real-calls/confirm-speaker above
    // (never return another user's record even if they guess the id).
    if (route === '/real-calls' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }

        const id = sanitize(new URL(request.url).searchParams.get('id'))
        if (!id) {
          return handleCORS(NextResponse.json({ error: "id is required." }, { status: 400 }))
        }

        const db = await getDb()
        const record = await dbQuery('realCalls', { id, userEmail: authedUser.email }, { one: true, label: 'realCalls.get' })
        if (!record) {
          return handleCORS(NextResponse.json({ error: "Real call not found." }, { status: 404 }))
        }

        return handleCORS(NextResponse.json(record))
      } catch (error) {
        console.error('Real-calls GET error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to fetch real call." }, { status: 500 }))
      }
    }

    // Real-call speaker confirmation + scoring - POST /api/real-calls/confirm-speaker
    // Takes a `ready_for_confirmation` realCalls record (produced by POST
    // /api/real-calls, Task 3) plus the human's choice of which detected
    // speaker label is the rep, relabels the transcript to the standard
    // `Rep: `/`Prospect: ` line format used everywhere else in this app (see
    // app/deck/page.js's handleTerminate), and runs it through the exact same
    // two-call scoring pipeline /api/boardroom uses (scoreTranscript() then
    // generateExecutiveSummary()) — not a reimplementation of that
    // combination, the same one.
    if (route === '/real-calls/confirm-speaker' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }

        const body = sanitizeObject(await request.json())
        const { id, repLabel } = body
        if (!id || !repLabel) {
          return handleCORS(NextResponse.json(
            { error: "id and repLabel are required." }, { status: 400 }
          ))
        }

        const db = await getDb()
        // Scoped to the caller's own email — same ownership-check spirit as
        // GET/DELETE /api/sessions above (never trust a client-supplied
        // email/id pair without also matching it to the authenticated user).
        const record = await dbQuery('realCalls', { id, userEmail: authedUser.email }, { one: true, label: 'realCalls.score' })
        if (!record) {
          return handleCORS(NextResponse.json({ error: "Real call not found." }, { status: 404 }))
        }

        if (record.status !== 'ready_for_confirmation') {
          return handleCORS(NextResponse.json(
            { error: "This call is not awaiting speaker confirmation." }, { status: 400 }
          ))
        }

        // Relabel to the same `Rep: `/`Prospect: ` line format the voice-mode
        // pipeline already produces (app/deck/page.js's handleTerminate) —
        // whichever detected label the human picked as repLabel becomes
        // "Rep", every other label becomes "Prospect". Two input shapes:
        // record.utterances (audio path, Task 2/3) uses {speaker, text};
        // record.pastedLines (paste path, Task 3) uses {label, text} — same
        // relabeling logic, different field name for the speaker tag.
        let transcript
        if (record.utterances) {
          transcript = record.utterances
            .map(u => `${u.speaker === repLabel ? 'Rep' : 'Prospect'}: ${u.text}`)
            .join('\n')
        } else {
          transcript = record.pastedLines
            .map(l => `${l.label === repLabel ? 'Rep' : 'Prospect'}: ${l.text}`)
            .join('\n')
        }

        // Same two-call pipeline /api/boardroom uses, destructured identically.
        const { weightedScore, criteria, criteriaSource, orgIdReceived, ...analyst } = await scoreTranscript(transcript, 'real-call', record.orgId)
        const executiveSummary = await generateExecutiveSummary(analyst, weightedScore, criteria, transcript)

        // Score-only privacy toggle (Sprint 119): when scoreOnlyMode is enabled
        // for the org, strip transcript data from the record after scoring. The
        // scores, grade, verdict and evidence summaries remain; only the raw
        // transcript, utterances and pastedLines are removed. This satisfies
        // enterprise privacy requirements where orgs want scoring insights
        // without retaining verbatim call recordings.
        const orgSettingsDoc = await dbQuery('orgSettings', { _id: record.orgId }, { one: true, label: 'orgSettings.scoreOnly' })
        const scoreOnlyMode = orgSettingsDoc?.features?.scoreOnlyMode === true

        const scoredFields = {
            status: 'scored',
            repLabel,
            finalScore: weightedScore,
            procurementScore: analyst.procurementScore,
            enablementScore: analyst.enablementScore,
            dimensions: analyst.dimensions,
            criteria,
            grade: executiveSummary.grade,
            verdict: executiveSummary.verdict,
            whatYouDidRight: executiveSummary.whatYouDidRight,
            whatYouDidRightEvidence: executiveSummary.whatYouDidRightEvidence,
            whatYouDidWrong: executiveSummary.whatYouDidWrong,
            whatYouDidWrongEvidence: executiveSummary.whatYouDidWrongEvidence,
            oneThingToFixNext: executiveSummary.oneThingToFixNext,
            oneThingToFixNextEvidence: executiveSummary.oneThingToFixNextEvidence,
            analysts: executiveSummary.analysts,
            scoredAt: new Date().toISOString(),
        }

        if (scoreOnlyMode) {
          // Write scores and strip transcript data in one atomic update
          await dbMutate('realCalls', 'updateOne', { id }, {
            $set: { ...scoredFields, transcriptRedacted: true },
            $unset: { transcript: '', utterances: '', pastedLines: '' },
          })
        } else {
          await dbMutate('realCalls', 'updateOne', { id }, {
            $set: { ...scoredFields, transcript },
          })
        }

        const scoredRecord = await dbQuery('realCalls', { id }, { one: true, label: 'realCalls.confirmSpeaker' })
        return handleCORS(NextResponse.json(scoredRecord))
      } catch (error) {
        console.error('Real-calls confirm-speaker error:', error)
        return handleCORS(NextResponse.json({ error: "Failed to score real call." }, { status: 500 }))
      }
    }

    // Persona access - GET /api/persona-access
    // Returns which of the 4 personas this user can access. If planTier is
    // unset (true for everyone right now), all 4 are unlocked — enforcement
    // only activates once a real planTier is set on a user's Clerk account.
    // Growth/Scale/Enterprise are unrestricted; only 'starter' is limited.
    const ALL_PERSONAS = ['richard', 'sandra', 'priya', 'rakesh']
    if (route === '/persona-access' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const unlocked = authedUser.planTier === 'starter'
          ? authedUser.selectedPersonas
          : ALL_PERSONAS
        return handleCORS(NextResponse.json({
          planTier: authedUser.planTier,
          unlocked
        }))
      } catch (error) {
        console.error('Persona-access GET error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load persona access." }, { status: 500 }
        ))
      }
    }

    // Persona access - POST /api/persona-access
    // Locks in a persona choice for Starter-tier users (any 2 of 4, first
    // come). No-ops for non-starter users since they're already unrestricted.
    // Once 2 are locked in, a third distinct choice is rejected with a clear
    // error rather than silently failing.
    if (route === '/persona-access' && method === 'POST') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const body = sanitizeObject(await request.json())
        const { personaId } = body
        if (!personaId || !ALL_PERSONAS.includes(personaId)) {
          return handleCORS(NextResponse.json({ error: "Invalid persona." }, { status: 400 }))
        }

        if (authedUser.planTier !== 'starter') {
          return handleCORS(NextResponse.json({ planTier: authedUser.planTier, unlocked: ALL_PERSONAS }))
        }

        if (authedUser.selectedPersonas.includes(personaId)) {
          return handleCORS(NextResponse.json({ planTier: 'starter', unlocked: authedUser.selectedPersonas }))
        }

        if (authedUser.selectedPersonas.length >= 2) {
          return handleCORS(NextResponse.json(
            { error: "Your plan includes 2 personas. Upgrade to unlock the rest.", unlocked: authedUser.selectedPersonas },
            { status: 403 }
          ))
        }

        const updatedSelection = [...authedUser.selectedPersonas, personaId]
        const client = await clerkClient()
        await client.users.updateUserMetadata(authedUser.userId, {
          publicMetadata: { selectedPersonas: updatedSelection }
        })

        return handleCORS(NextResponse.json({ planTier: 'starter', unlocked: updatedSelection }))
      } catch (error) {
        console.error('Persona-access POST error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to update persona access." }, { status: 500 }
        ))
      }
    }
// Boardroom Review - POST /api/boardroom
// Sprint 47 fixed 4 other unauthenticated billed-AI endpoints
// (/api/test, /api/negotiate, /api/scorecard, /api/coach); this was the one
// deliberately left for its own pass — it also trusted a client-supplied
// orgId (previously flagged, not fixed, as Known Issue 5a). Same principle
// as every other authed, org-scoped endpoint in this file: the client says
// what it wants scored, never who it's authorized to act as. orgId is no
// longer read from the request body at all — derived server-side from the
// authenticated user's own email domain, exactly like /api/admin/criteria
// and /api/real-calls already do (same code, same behavior on a
// domain-less email: 400, not a silent DEFAULT_CRITERIA fallback).
if (route === '/boardroom' && method === 'POST') {
  try {
    const authedUser = await getAuthedUser()
    if (!authedUser) {
      return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
    }
    const orgId = authedUser.orgId
    if (!orgId) return handleCORS(NextResponse.json(
      { error: "Unable to determine organization from account email" }, { status: 400 }
    ))

    // Rate limit: expensive Gemini scoring call (Sprint 83)
    const rlDb = await getDb()
    const rlRes = await enforceRateLimit(request, rlDb, authedUser.email, 'boardroom')
    if (rlRes) return handleCORS(rlRes)

    const body = sanitizeObject(await request.json())
    const { transcript, persona } = body

    if (!transcript || !persona) {
      return handleCORS(NextResponse.json(
        { error: "transcript and persona required" }, { status: 400 }
      ))
    }

    if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
      return handleCORS(NextResponse.json(
        { error: "API key not configured" }, { status: 500 }
      ))
    }

    // CALL 1 — Combined analyst: procurement + enablement + the org's skill dimensions.
    // Shared with the POST /api/sessions score-forgery check — see scoreTranscript()
    // near the top of this file.
    const { weightedScore, criteria, criteriaSource, orgIdReceived, ...analyst } = await scoreTranscript(transcript, persona, orgId)
    console.log(`[/api/boardroom] persona=${persona} orgIdReceived=${orgIdReceived} criteriaSource=${criteriaSource} criteriaKeys=${criteria.map(c => c.key).join(',')}`)

    // CALL 2 — Executive summarizer. Extracted into generateExecutiveSummary()
    // near scoreTranscript() (prerequisite refactor for the upcoming
    // real-call-scoring feature) — same prompt/schema/logic as before, just
    // no longer inlined here.
    const executiveSummary = await generateExecutiveSummary(analyst, weightedScore, criteria, transcript)

    // Canonical Evaluation PR2 — shadow-write only. This record is additive
    // infrastructure: no existing product path depends on it. A persistence
    // failure must never turn a successful boardroom review into a failed one.
    let scoreResultId = null
    try {
      const scoreResult = {
        id: uuidv4(),
        userEmail: authedUser.email,
        orgId,
        workspaceId: authedUser.workspaceId,
        persona,
        source: EVALUATION_SOURCE_PRACTICE,
        transcriptHash: hashTranscript(transcript),
        scoringVersion: SCORING_VERSION,
        modelId: SCORING_MODEL_ID,
        criteriaSnapshot: criteria,
        criteriaFingerprint: fingerprintCriteria(criteria),
        finalScore: weightedScore,
        procurementScore: analyst.procurementScore,
        enablementScore: analyst.enablementScore,
        dimensions: analyst.dimensions,
        grade: executiveSummary.grade,
        status: 'ready',
        createdAt: new Date().toISOString(),
        consumedAt: null,
      }
      await dbMutate('scoreResults', 'insertOne', scoreResult)
      scoreResultId = scoreResult.id
    } catch (shadowWriteError) {
      console.error('Canonical scoreResult shadow write failed, continuing without scoreResultId:', shadowWriteError)
    }

    return handleCORS(NextResponse.json({
      procurementScore: analyst.procurementScore,
      enablementScore: analyst.enablementScore,
      finalScore: weightedScore,
      grade: executiveSummary.grade,
      verdict: executiveSummary.verdict,
      whatYouDidRight: executiveSummary.whatYouDidRight,
      whatYouDidRightEvidence: executiveSummary.whatYouDidRightEvidence,
      whatYouDidWrong: executiveSummary.whatYouDidWrong,
      whatYouDidWrongEvidence: executiveSummary.whatYouDidWrongEvidence,
      oneThingToFixNext: executiveSummary.oneThingToFixNext,
      oneThingToFixNextEvidence: executiveSummary.oneThingToFixNextEvidence,
      dimensions: analyst.dimensions,
      criteria,
      // Diagnostic fields (Sprint 38) — not used by the UI, visible in the
      // browser Network tab and Vercel logs so a "why didn't my custom
      // criteria show up" report is instantly diagnosable instead of
      // requiring a repro: was an orgId even received, and did it resolve to
      // this org's saved criteria or the default fallback.
      criteriaSource,
      orgIdReceived,
      analysts: executiveSummary.analysts,
      ...(scoreResultId ? { scoreResultId } : {})
    }))

  } catch (error) {
    console.error('Boardroom error:', error)
    return handleCORS(NextResponse.json(
      { error: "Boardroom review failed." }, { status: 500 }
    ))
  }
  }
    // GET /api/analytics — Performance intelligence layer (Sprint 56)
    //
    // Manager-only. Returns time-series trends, skill gap analysis, per-rep
    // improvement velocity, persona difficulty breakdown, and auto-generated
    // coaching insights. This is the data-flywheel endpoint — the intelligence
    // that only exists because RepReady ran the simulations.
    //
    // Query params:
    //   ?range=30|60|90|all  — lookback window in days (default 90)
    //   ?repEmail=x          — filter to a single rep (optional)
    if (route === '/analytics' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden — manager role required" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const db = await getDb()
        const rl = await enforceRateLimit(request, db, `analytics:${authedUser.id}`, 'admin')
        if (rl) return handleCORS(rl)

        const url = new URL(request.url)
        const range = parseInt(url.searchParams.get('range') || '90', 10)
        const repEmail = sanitize(url.searchParams.get('repEmail')) || null

        const criteria = await getCriteriaForOrg(orgId)
        const DIMENSION_KEYS = criteria.map(c => c.key)

        // Build query with time range
        const query = { orgId }
        if (repEmail) query.userEmail = repEmail
        if (range && range !== 0 && !isNaN(range)) {
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - range)
          query.createdAt = { $gte: cutoff.toISOString() }
        }

        const sessions = await db.collection('sessions')
          .find(query)
          .sort({ createdAt: 1 })
          .limit(50000)
          .maxTimeMS(HEAVY_QUERY_TIMEOUT_MS).toArray()

        if (!sessions.length) {
          return handleCORS(NextResponse.json({
            orgId,
            range,
            totalSessions: 0,
            trends: { weekly: [] },
            repProgressions: [],
            dimensionGaps: [],
            personaAnalysis: [],
            insights: [],
            criteria
          }))
        }

        // --- 1. Weekly score trends (team-wide) ---
        const weeklyMap = {}
        for (const s of sessions) {
          const d = new Date(s.createdAt)
          // ISO week key: Monday of that week
          const day = d.getDay()
          const diff = d.getDate() - day + (day === 0 ? -6 : 1)
          const monday = new Date(d)
          monday.setDate(diff)
          const weekKey = monday.toISOString().slice(0, 10)

          if (!weeklyMap[weekKey]) {
            weeklyMap[weekKey] = { week: weekKey, sessions: 0, scoreSum: 0, uniqueReps: new Set(), dimensionSums: {}, dimensionCounts: {} }
            for (const k of DIMENSION_KEYS) { weeklyMap[weekKey].dimensionSums[k] = 0; weeklyMap[weekKey].dimensionCounts[k] = 0 }
          }
          weeklyMap[weekKey].sessions++
          weeklyMap[weekKey].scoreSum += (s.finalScore || 0)
          weeklyMap[weekKey].uniqueReps.add(s.userEmail)
          if (s.dimensions && typeof s.dimensions === 'object') {
            for (const k of DIMENSION_KEYS) {
              if (typeof s.dimensions[k] === 'number') {
                weeklyMap[weekKey].dimensionSums[k] += s.dimensions[k]
                weeklyMap[weekKey].dimensionCounts[k]++
              }
            }
          }
        }
        const weeklyTrends = Object.values(weeklyMap)
          .sort((a, b) => a.week.localeCompare(b.week))
          .map(w => ({
            week: w.week,
            sessions: w.sessions,
            avgScore: Math.round(w.scoreSum / w.sessions),
            activeReps: w.uniqueReps.size,
            dimensions: Object.fromEntries(
              DIMENSION_KEYS.map(k => [k, w.dimensionCounts[k] > 0 ? Math.round(w.dimensionSums[k] / w.dimensionCounts[k]) : null])
            )
          }))

        // --- 2. Per-rep progression (improvement velocity) ---
        const repMap = {}
        for (const s of sessions) {
          if (!repMap[s.userEmail]) repMap[s.userEmail] = []
          repMap[s.userEmail].push(s)
        }

        const repProgressions = Object.entries(repMap).map(([email, repSessions]) => {
          // Sort chronologically
          repSessions.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))

          const totalSessions = repSessions.length
          const scores = repSessions.map(s => s.finalScore || 0)
          const latestScore = scores[scores.length - 1]
          const firstScore = scores[0]
          const improvementRate = totalSessions >= 2 ? Math.round(latestScore - firstScore) : 0

          // Rolling 5-session average for smoothed trend
          const rollingAvg = scores.map((_, i) => {
            const window = scores.slice(Math.max(0, i - 4), i + 1)
            return Math.round(window.reduce((a, b) => a + b, 0) / window.length)
          })

          // Dimension averages for this rep
          const dimSums = {}; const dimCounts = {}
          for (const k of DIMENSION_KEYS) { dimSums[k] = 0; dimCounts[k] = 0 }
          for (const s of repSessions) {
            if (s.dimensions && typeof s.dimensions === 'object') {
              for (const k of DIMENSION_KEYS) {
                if (typeof s.dimensions[k] === 'number') {
                  dimSums[k] += s.dimensions[k]
                  dimCounts[k]++
                }
              }
            }
          }
          const dimensionAvgs = Object.fromEntries(
            DIMENSION_KEYS.map(k => [k, dimCounts[k] > 0 ? Math.round(dimSums[k] / dimCounts[k]) : null])
          )

          // Weakest and strongest dimensions for this rep
          let weakest = null, strongest = null, minDim = Infinity, maxDim = -1
          for (const k of DIMENSION_KEYS) {
            if (dimensionAvgs[k] != null) {
              if (dimensionAvgs[k] < minDim) { minDim = dimensionAvgs[k]; weakest = k }
              if (dimensionAvgs[k] > maxDim) { maxDim = dimensionAvgs[k]; strongest = k }
            }
          }

          // Best qualification status ever achieved
          let bestQual = null, bestQualIdx = -1
          for (const s of repSessions) {
            if (s.qualificationStatus && QUALIFICATION_STAGES.includes(s.qualificationStatus)) {
              const idx = QUALIFICATION_STAGES.indexOf(s.qualificationStatus)
              if (idx > bestQualIdx) { bestQualIdx = idx; bestQual = s.qualificationStatus }
            }
          }

          // Last practiced
          const lastPracticed = repSessions[repSessions.length - 1].createdAt
          const daysSinceLast = Math.round((Date.now() - new Date(lastPracticed).getTime()) / (1000 * 60 * 60 * 24))

          return {
            email,
            totalSessions,
            latestScore,
            improvementRate,
            rollingAvg,
            dimensionAvgs,
            weakestDimension: weakest,
            strongestDimension: strongest,
            bestQualificationStatus: bestQual,
            lastPracticed,
            daysSinceLast,
            // Improvement velocity: score change per session (last 10 vs first 10)
            velocity: totalSessions >= 10
              ? Math.round(
                  (scores.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, scores.length) -
                   scores.slice(0, 5).reduce((a, b) => a + b, 0) / Math.min(5, scores.length))
                )
              : null
          }
        }).sort((a, b) => b.latestScore - a.latestScore)

        // --- 3. Dimension gap analysis (team-wide) ---
        const teamDimSums = {}; const teamDimCounts = {}
        for (const k of DIMENSION_KEYS) { teamDimSums[k] = 0; teamDimCounts[k] = 0 }
        for (const s of sessions) {
          if (s.dimensions && typeof s.dimensions === 'object') {
            for (const k of DIMENSION_KEYS) {
              if (typeof s.dimensions[k] === 'number') {
                teamDimSums[k] += s.dimensions[k]
                teamDimCounts[k]++
              }
            }
          }
        }
        const dimensionGaps = DIMENSION_KEYS
          .map(k => ({
            key: k,
            name: criteria.find(c => c.key === k)?.name || k,
            avgScore: teamDimCounts[k] > 0 ? Math.round(teamDimSums[k] / teamDimCounts[k]) : null,
            sessionsScored: teamDimCounts[k],
            // How many reps are below 60 on this dimension
            repsBelow60: Object.values(repMap).filter(repSessions => {
              const dimScores = repSessions
                .filter(s => s.dimensions && typeof s.dimensions[k] === 'number')
                .map(s => s.dimensions[k])
              if (!dimScores.length) return false
              return dimScores.reduce((a, b) => a + b, 0) / dimScores.length < 60
            }).length
          }))
          .filter(d => d.avgScore != null)
          .sort((a, b) => a.avgScore - b.avgScore)

        // --- 4. Persona difficulty analysis ---
        const personaMap = {}
        for (const s of sessions) {
          const p = s.persona || 'unknown'
          if (!personaMap[p]) personaMap[p] = { sessions: 0, scoreSum: 0, qualCounts: {} }
          personaMap[p].sessions++
          personaMap[p].scoreSum += (s.finalScore || 0)
          const qs = s.qualificationStatus || 'Unknown'
          personaMap[p].qualCounts[qs] = (personaMap[p].qualCounts[qs] || 0) + 1
        }
        const personaAnalysis = Object.entries(personaMap).map(([persona, data]) => ({
          persona,
          sessions: data.sessions,
          avgScore: Math.round(data.scoreSum / data.sessions),
          qualificationBreakdown: data.qualCounts
        })).sort((a, b) => a.avgScore - b.avgScore)

        // --- 5. Auto-generated coaching insights ---
        const insights = []

        // Insight: team-wide weakest dimension
        if (dimensionGaps.length > 0) {
          const weakest = dimensionGaps[0]
          insights.push({
            type: 'skill_gap',
            severity: weakest.avgScore < 50 ? 'high' : weakest.avgScore < 65 ? 'medium' : 'low',
            title: `Team-wide gap: ${weakest.name}`,
            detail: `Your team averages ${weakest.avgScore}/100 on ${weakest.name} — ${weakest.repsBelow60} rep${weakest.repsBelow60 !== 1 ? 's are' : ' is'} below 60. This is the biggest coaching opportunity.`
          })
        }

        // Insight: reps who haven't practiced in 14+ days
        const inactiveReps = repProgressions.filter(r => r.daysSinceLast >= 14)
        if (inactiveReps.length > 0) {
          insights.push({
            type: 'engagement',
            severity: inactiveReps.length > repProgressions.length / 2 ? 'high' : 'medium',
            title: `${inactiveReps.length} rep${inactiveReps.length !== 1 ? 's' : ''} inactive 14+ days`,
            detail: `${inactiveReps.map(r => r.email.split('@')[0]).join(', ')} ${inactiveReps.length !== 1 ? 'haven\'t' : 'hasn\'t'} practiced in over two weeks.`
          })
        }

        // Insight: persona with lowest scores (hardest buyer)
        if (personaAnalysis.length > 1) {
          const hardest = personaAnalysis[0]
          const easiest = personaAnalysis[personaAnalysis.length - 1]
          if (easiest.avgScore - hardest.avgScore >= 10) {
            insights.push({
              type: 'persona_difficulty',
              severity: 'low',
              title: `${hardest.persona} is the toughest buyer`,
              detail: `Your team averages ${hardest.avgScore} against ${hardest.persona} vs ${easiest.avgScore} against ${easiest.persona} — a ${easiest.avgScore - hardest.avgScore}-point gap. Consider targeted practice sessions.`
            })
          }
        }

        // Insight: improving vs declining reps
        const improvingReps = repProgressions.filter(r => r.improvementRate > 10)
        const decliningReps = repProgressions.filter(r => r.improvementRate < -10)
        if (improvingReps.length > 0) {
          insights.push({
            type: 'momentum',
            severity: 'low',
            title: `${improvingReps.length} rep${improvingReps.length !== 1 ? 's' : ''} trending up`,
            detail: `${improvingReps.map(r => `${r.email.split('@')[0]} (+${r.improvementRate})`).join(', ')} — scores improving from first to latest session.`
          })
        }
        if (decliningReps.length > 0) {
          insights.push({
            type: 'risk',
            severity: 'high',
            title: `${decliningReps.length} rep${decliningReps.length !== 1 ? 's' : ''} trending down`,
            detail: `${decliningReps.map(r => `${r.email.split('@')[0]} (${r.improvementRate})`).join(', ')} — scores declining. May need 1:1 coaching.`
          })
        }

        // Insight: team is ready for harder buyers
        const qualifiedOrElite = repProgressions.filter(r =>
          r.bestQualificationStatus === 'Qualified' || r.bestQualificationStatus === 'Elite'
        ).length
        if (qualifiedOrElite > repProgressions.length * 0.6 && repProgressions.length >= 3) {
          insights.push({
            type: 'readiness',
            severity: 'low',
            title: 'Team ready for higher difficulty',
            detail: `${qualifiedOrElite} of ${repProgressions.length} reps have reached Qualified or Elite. Consider increasing baseline hostility or introducing harder scenarios.`
          })
        }

        return handleCORS(NextResponse.json({
          orgId,
          range,
          totalSessions: sessions.length,
          trends: { weekly: weeklyTrends },
          repProgressions,
          dimensionGaps,
          personaAnalysis,
          insights,
          criteria
        }))
      } catch (error) {
        console.error('Analytics error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load analytics." }, { status: 500 }
        ))
      }
    }

    // GET /api/analytics/revenue — Revenue attribution layer
    //
    // Manager-only. Closes the data loop: correlates RepReady practice sessions
    // with CRM deal outcomes. Returns practiced-vs-unpracticed win rates,
    // deal velocity comparison, practice frequency vs deal size,
    // and auto-generated revenue insights.
    //
    // Query params:
    //   ?range=30|60|90|180|all  — lookback window in days (default 90)
    if (route === '/analytics/revenue' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden — manager role required" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const db = await getDb()
        const rl = await enforceRateLimit(request, db, `analytics:${authedUser.id}`, 'admin')
        if (rl) return handleCORS(rl)

        const workspaceId = authedUser.workspaceId
        const url = new URL(request.url)
        const range = parseInt(url.searchParams.get('range') || '90', 10)

        // Fetch workspace CRM settings
        const wsDoc = workspaceId ? await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'analytics.crm.settings' }) : null
        const adapter = getCrmAdapter(wsDoc?.crm?.provider)
        const hasCrm = !!(adapter && wsDoc?.crm?.creds)

        // Build session query
        const sessionQuery = { orgId }
        if (range && range !== 0 && !isNaN(range)) {
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - range)
          sessionQuery.createdAt = { $gte: cutoff.toISOString() }
        }

        const allSessions = await db.collection('sessions')
          .find(sessionQuery)
          .sort({ createdAt: 1 })
          .limit(50000)
          .maxTimeMS(HEAVY_QUERY_TIMEOUT_MS).toArray()

        if (!allSessions.length) {
          return handleCORS(NextResponse.json({
            orgId,
            range,
            hasCrm,
            totalSessions: 0,
            dealTaggedSessions: 0,
            uniqueDeals: 0,
            attribution: null,
            dealBreakdown: [],
            repAttribution: [],
            insights: []
          }))
        }

        // Split sessions into deal-tagged vs untagged
        const taggedSessions = allSessions.filter(s => s.crmDealId)
        const untaggedSessions = allSessions.filter(s => !s.crmDealId)

        // Group tagged sessions by deal
        const dealMap = {}
        for (const s of taggedSessions) {
          if (!dealMap[s.crmDealId]) {
            dealMap[s.crmDealId] = {
              dealId: s.crmDealId,
              dealName: s.crmDealName || s.crmDealId,
              sessions: [],
              reps: new Set()
            }
          }
          dealMap[s.crmDealId].sessions.push(s)
          dealMap[s.crmDealId].reps.add(s.userEmail)
        }

        // Use pre-synced deal outcomes from the cron job when available,
        // then fill gaps from live CRM for deals that haven't been synced yet.
        let dealOutcomes = {} // dealId -> { stage, amount, closeDate, won, lost }

        // Phase 2: check for pre-synced outcomes written by /api/cron/sync-deal-outcomes
        for (const [dealId, d] of Object.entries(dealMap)) {
          const syncedSession = d.sessions.find(s => s.dealOutcome && s.dealOutcome !== 'open')
          if (syncedSession) {
            dealOutcomes[dealId] = {
              dealId,
              stage: syncedSession.dealStage || '',
              amount: syncedSession.dealAmount || 0,
              closeDate: syncedSession.dealClosedAt || null,
              won: syncedSession.dealOutcome === 'won',
              lost: syncedSession.dealOutcome === 'lost',
              open: false,
            }
          }
        }

        // Fall back to live CRM lookup for deals without synced outcomes
        if (hasCrm) {
          try {
            // Try to open a CRM session using a manager-level lookup
            // We need any valid email to find deals — use the first tagged session's email
            const sampleEmail = taggedSessions.length > 0 ? taggedSessions[0].userEmail : null
            if (sampleEmail) {
              const sess = await openCrmSession(adapter, fetch, wsDoc.crm.creds, workspaceId, sampleEmail)
              if (sess.ok) {
                const labels = await adapter.stageLabels(fetch, sess.ctx)
                // Fetch outcome for deals not already resolved by the cron sync (batch, up to 50)
                const dealIds = Object.keys(dealMap).filter(id => !dealOutcomes[id]).slice(0, 50)
                const outcomes = await Promise.allSettled(
                  dealIds.map(async (dealId) => {
                    try {
                      const got = await adapter.getDeal(fetch, sess.ctx, dealId)
                      if (got.ok && got.deal) {
                        const stageName = labels[got.deal.stage] || got.deal.stage || ''
                        const isWon = /closed[\s-]*won|won/i.test(stageName)
                        const isLost = /closed[\s-]*lost|lost/i.test(stageName)
                        return {
                          dealId,
                          stage: stageName,
                          amount: got.deal.amount || 0,
                          closeDate: got.deal.closeDate || null,
                          won: isWon,
                          lost: isLost,
                          open: !isWon && !isLost
                        }
                      }
                    } catch { /* skip failed lookups */ }
                    return null
                  })
                )
                for (const r of outcomes) {
                  if (r.status === 'fulfilled' && r.value) {
                    dealOutcomes[r.value.dealId] = r.value
                  }
                }
              }
            }
          } catch (crmErr) {
            console.warn('[analytics/revenue] CRM lookup failed, continuing without outcomes:', crmErr?.message)
          }
        }

        // --- Build deal breakdown ---
        const dealBreakdown = Object.values(dealMap).map(d => {
          const outcome = dealOutcomes[d.dealId] || null
          const sessionScores = d.sessions.map(s => s.finalScore || 0)
          const avgScore = sessionScores.length
            ? Math.round(sessionScores.reduce((a, b) => a + b, 0) / sessionScores.length)
            : 0
          const bestScore = Math.max(...sessionScores)
          const firstPractice = d.sessions[0].createdAt
          const lastPractice = d.sessions[d.sessions.length - 1].createdAt

          return {
            dealId: d.dealId,
            dealName: d.dealName,
            practiceCount: d.sessions.length,
            reps: [...d.reps],
            avgScore,
            bestScore,
            firstPractice,
            lastPractice,
            stage: outcome?.stage || null,
            amount: outcome?.amount || null,
            closeDate: outcome?.closeDate || null,
            won: outcome?.won || false,
            lost: outcome?.lost || false,
            open: outcome?.open ?? true
          }
        }).sort((a, b) => (b.amount || 0) - (a.amount || 0))

        // --- Attribution metrics ---
        const dealsWithOutcome = dealBreakdown.filter(d => d.won || d.lost)
        const wonDeals = dealsWithOutcome.filter(d => d.won)
        const lostDeals = dealsWithOutcome.filter(d => d.lost)
        const openDeals = dealBreakdown.filter(d => d.open)

        const practicedWinRate = dealsWithOutcome.length > 0
          ? Math.round((wonDeals.length / dealsWithOutcome.length) * 100)
          : null

        const totalPracticedRevenue = wonDeals.reduce((sum, d) => sum + (d.amount || 0), 0)
        const avgDealSize = wonDeals.length > 0
          ? Math.round(totalPracticedRevenue / wonDeals.length)
          : 0

        const pipelineAtRisk = openDeals
          .filter(d => d.avgScore < 60)
          .reduce((sum, d) => sum + (d.amount || 0), 0)

        const pipelinePracticed = openDeals.reduce((sum, d) => sum + (d.amount || 0), 0)

        const attribution = {
          practicedDeals: dealBreakdown.length,
          dealsWithOutcome: dealsWithOutcome.length,
          wonDeals: wonDeals.length,
          lostDeals: lostDeals.length,
          openDeals: openDeals.length,
          practicedWinRate,
          totalPracticedRevenue,
          avgDealSize,
          pipelinePracticed,
          pipelineAtRisk,
          avgPracticeSessionsPerDeal: dealBreakdown.length > 0
            ? Math.round((taggedSessions.length / dealBreakdown.length) * 10) / 10
            : 0
        }

        // --- Per-rep attribution ---
        const repDealMap = {}
        for (const s of taggedSessions) {
          if (!repDealMap[s.userEmail]) {
            repDealMap[s.userEmail] = { deals: new Set(), sessions: 0, wonDeals: new Set(), revenue: 0 }
          }
          repDealMap[s.userEmail].deals.add(s.crmDealId)
          repDealMap[s.userEmail].sessions++
        }
        for (const d of wonDeals) {
          for (const rep of d.reps) {
            if (repDealMap[rep]) {
              repDealMap[rep].wonDeals.add(d.dealId)
              repDealMap[rep].revenue += (d.amount || 0)
            }
          }
        }
        const repAttribution = Object.entries(repDealMap)
          .map(([email, data]) => ({
            email,
            practicedDeals: data.deals.size,
            practiceSessionsTotal: data.sessions,
            wonDeals: data.wonDeals.size,
            attributedRevenue: data.revenue
          }))
          .sort((a, b) => b.attributedRevenue - a.attributedRevenue)

        // --- Revenue insights ---
        const insights = []

        if (practicedWinRate !== null && practicedWinRate > 0) {
          insights.push({
            type: 'win_rate',
            severity: practicedWinRate >= 60 ? 'positive' : practicedWinRate >= 40 ? 'neutral' : 'negative',
            title: `${practicedWinRate}% win rate on practiced deals`,
            detail: `Of ${dealsWithOutcome.length} deals with outcomes, ${wonDeals.length} were won and ${lostDeals.length} lost. Reps who practiced before calls closed at ${practicedWinRate}%.`
          })
        }

        if (totalPracticedRevenue > 0) {
          const formatted = totalPracticedRevenue >= 1000000
            ? `$${(totalPracticedRevenue / 1000000).toFixed(1)}M`
            : totalPracticedRevenue >= 1000
              ? `$${(totalPracticedRevenue / 1000).toFixed(0)}K`
              : `$${totalPracticedRevenue}`
          insights.push({
            type: 'revenue',
            severity: 'positive',
            title: `${formatted} in practiced-deal revenue`,
            detail: `${wonDeals.length} won deal${wonDeals.length !== 1 ? 's' : ''} where reps practiced beforehand generated ${formatted} in total revenue.`
          })
        }

        if (pipelineAtRisk > 0) {
          const formatted = pipelineAtRisk >= 1000000
            ? `$${(pipelineAtRisk / 1000000).toFixed(1)}M`
            : pipelineAtRisk >= 1000
              ? `$${(pipelineAtRisk / 1000).toFixed(0)}K`
              : `$${pipelineAtRisk}`
          const atRiskCount = openDeals.filter(d => d.avgScore < 60).length
          insights.push({
            type: 'pipeline_risk',
            severity: 'high',
            title: `${formatted} pipeline at risk (low practice scores)`,
            detail: `${atRiskCount} open deal${atRiskCount !== 1 ? 's' : ''} have an average practice score below 60 — these deals may need additional preparation.`
          })
        }

        // High-practice deals performing better
        const highPracticeDeals = dealsWithOutcome.filter(d => d.practiceCount >= 3)
        const lowPracticeDeals = dealsWithOutcome.filter(d => d.practiceCount < 3)
        if (highPracticeDeals.length >= 2 && lowPracticeDeals.length >= 2) {
          const highWinRate = Math.round((highPracticeDeals.filter(d => d.won).length / highPracticeDeals.length) * 100)
          const lowWinRate = Math.round((lowPracticeDeals.filter(d => d.won).length / lowPracticeDeals.length) * 100)
          if (highWinRate > lowWinRate) {
            insights.push({
              type: 'practice_frequency',
              severity: 'positive',
              title: `3+ practice sessions = ${highWinRate - lowWinRate}pp higher win rate`,
              detail: `Deals with 3+ practice sessions won at ${highWinRate}% vs ${lowWinRate}% for deals with fewer sessions — a ${highWinRate - lowWinRate} percentage-point lift.`
            })
          }
        }

        // Rep with most attributed revenue
        if (repAttribution.length > 0 && repAttribution[0].attributedRevenue > 0) {
          const top = repAttribution[0]
          insights.push({
            type: 'top_performer',
            severity: 'positive',
            title: `Top performer: ${top.email.split('@')[0]}`,
            detail: `${top.email.split('@')[0]} practiced for ${top.practicedDeals} deals, won ${top.wonDeals}, generating $${top.attributedRevenue.toLocaleString()} in attributed revenue.`
          })
        }

        // Deals that need practice
        const unpracticedHighValue = openDeals
          .filter(d => d.practiceCount <= 1 && (d.amount || 0) > avgDealSize)
        if (unpracticedHighValue.length > 0) {
          insights.push({
            type: 'coaching_opportunity',
            severity: 'medium',
            title: `${unpracticedHighValue.length} high-value deal${unpracticedHighValue.length !== 1 ? 's' : ''} under-practiced`,
            detail: `${unpracticedHighValue.map(d => d.dealName).slice(0, 3).join(', ')}${unpracticedHighValue.length > 3 ? ` and ${unpracticedHighValue.length - 3} more` : ''} — above-average deal size with minimal practice.`
          })
        }

        return handleCORS(NextResponse.json({
          orgId,
          range,
          hasCrm,
          totalSessions: allSessions.length,
          dealTaggedSessions: taggedSessions.length,
          uniqueDeals: Object.keys(dealMap).length,
          attribution,
          dealBreakdown,
          repAttribution,
          insights
        }))
      } catch (error) {
        console.error('Revenue analytics error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load revenue analytics." }, { status: 500 }
        ))
      }
    }

    // GET /api/analytics/coaching — Manager coaching hub (Sprint 86)
    //
    // Manager-only. Per-rep coaching scorecards combining practice metrics,
    // skill trends, deal readiness, and actionable coaching recommendations.
    // This is the manager workflow layer — connects analytics + revenue data
    // into "what to coach each rep on" with specific actions.
    //
    // Query params:
    //   ?range=30|60|90|180|all  — lookback window in days (default 90)
    //   ?repEmail=x              — filter to a single rep (optional)
    if (route === '/analytics/coaching' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden — manager role required" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const workspaceId = authedUser.workspaceId
        const url = new URL(request.url)
        const range = parseInt(url.searchParams.get('range') || '90', 10)
        const repEmailFilter = sanitize(url.searchParams.get('repEmail')) || null

        const db = await getDb()
        const rl = await enforceRateLimit(request, db, `analytics:${authedUser.id}`, 'admin')
        if (rl) return handleCORS(rl)

        const criteria = await getCriteriaForOrg(orgId)
        const DIMENSION_KEYS = criteria.map(c => c.key)

        // Build session query
        const sessionQuery = { orgId }
        if (repEmailFilter) sessionQuery.userEmail = repEmailFilter
        if (range && range !== 0 && !isNaN(range)) {
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - range)
          sessionQuery.createdAt = { $gte: cutoff.toISOString() }
        }

        const allSessions = await db.collection('sessions')
          .find(sessionQuery)
          .sort({ createdAt: 1 })
          .limit(50000)
          .maxTimeMS(HEAVY_QUERY_TIMEOUT_MS).toArray()

        if (!allSessions.length) {
          return handleCORS(NextResponse.json({
            orgId, range, totalSessions: 0, repScorecards: [], teamSummary: null, criteria
          }))
        }

        // --- Group sessions by rep ---
        const repMap = {}
        for (const s of allSessions) {
          if (!repMap[s.userEmail]) repMap[s.userEmail] = []
          repMap[s.userEmail].push(s)
        }

        // --- CRM deal data (if available) ---
        const wsDoc = workspaceId ? await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'coaching.crm.settings' }) : null
        const adapter = getCrmAdapter(wsDoc?.crm?.provider)
        const hasCrm = !!(adapter && wsDoc?.crm?.creds)

        // --- Build per-rep coaching scorecards ---
        const repScorecards = []

        for (const [email, repSessions] of Object.entries(repMap)) {
          repSessions.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))

          const totalSessions = repSessions.length
          const scores = repSessions.map(s => s.finalScore || 0)
          const latestScore = scores[scores.length - 1]
          const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)

          // Improvement velocity: last 5 avg vs first 5 avg
          const first5Avg = scores.length >= 5
            ? Math.round(scores.slice(0, 5).reduce((a, b) => a + b, 0) / 5)
            : Math.round(scores.slice(0, Math.ceil(scores.length / 2)).reduce((a, b) => a + b, 0) / Math.ceil(scores.length / 2))
          const last5Avg = scores.length >= 5
            ? Math.round(scores.slice(-5).reduce((a, b) => a + b, 0) / 5)
            : Math.round(scores.slice(-Math.ceil(scores.length / 2)).reduce((a, b) => a + b, 0) / Math.ceil(scores.length / 2))
          const improvementVelocity = last5Avg - first5Avg

          // Practice frequency: sessions per week
          const firstDate = new Date(repSessions[0].createdAt)
          const lastDate = new Date(repSessions[repSessions.length - 1].createdAt)
          const weekSpan = Math.max(1, (lastDate - firstDate) / (7 * 24 * 60 * 60 * 1000))
          const sessionsPerWeek = totalSessions > 1 ? Math.round((totalSessions / weekSpan) * 10) / 10 : totalSessions

          // Days since last practice
          const daysSinceLastPractice = Math.round((Date.now() - lastDate) / (24 * 60 * 60 * 1000))

          // Dimension analysis: avg per dimension + identify weakest/strongest
          const dimSums = {}; const dimCounts = {}
          for (const k of DIMENSION_KEYS) { dimSums[k] = 0; dimCounts[k] = 0 }

          // Also track recent (last 5) dimension scores for trend
          const recentSessions = repSessions.slice(-5)
          const recentDimSums = {}; const recentDimCounts = {}
          for (const k of DIMENSION_KEYS) { recentDimSums[k] = 0; recentDimCounts[k] = 0 }

          for (const s of repSessions) {
            if (s.dimensions && typeof s.dimensions === 'object') {
              for (const k of DIMENSION_KEYS) {
                if (typeof s.dimensions[k] === 'number') {
                  dimSums[k] += s.dimensions[k]
                  dimCounts[k]++
                }
              }
            }
          }
          for (const s of recentSessions) {
            if (s.dimensions && typeof s.dimensions === 'object') {
              for (const k of DIMENSION_KEYS) {
                if (typeof s.dimensions[k] === 'number') {
                  recentDimSums[k] += s.dimensions[k]
                  recentDimCounts[k]++
                }
              }
            }
          }

          const dimensionScores = DIMENSION_KEYS.map(k => {
            const criterionDef = criteria.find(c => c.key === k)
            const allAvg = dimCounts[k] > 0 ? Math.round(dimSums[k] / dimCounts[k]) : null
            const recentAvg = recentDimCounts[k] > 0 ? Math.round(recentDimSums[k] / recentDimCounts[k]) : null
            const trend = (allAvg !== null && recentAvg !== null) ? recentAvg - allAvg : 0
            return {
              key: k,
              name: criterionDef?.name || k,
              avgScore: allAvg,
              recentAvg,
              trend // positive = improving, negative = declining
            }
          }).filter(d => d.avgScore !== null)

          const weakest = dimensionScores.length > 0
            ? [...dimensionScores].sort((a, b) => a.avgScore - b.avgScore).slice(0, 2)
            : []
          const strongest = dimensionScores.length > 0
            ? [...dimensionScores].sort((a, b) => b.avgScore - a.avgScore).slice(0, 2)
            : []
          const declining = dimensionScores.filter(d => d.trend < -5)

          // Deal readiness: how many deals tagged, how practiced
          const dealTagged = repSessions.filter(s => s.crmDealId)
          const uniqueDeals = [...new Set(dealTagged.map(s => s.crmDealId))]

          // Grade distribution
          const grades = { 'Elite': 0, 'Strong': 0, 'Qualified': 0, 'Not Qualified': 0 }
          for (const s of repSessions) {
            if (s.grade && grades[s.grade] !== undefined) grades[s.grade]++
          }

          // --- Generate coaching actions ---
          const coachingActions = []

          // Action: skill gap coaching
          if (weakest.length > 0 && weakest[0].avgScore < 50) {
            coachingActions.push({
              priority: 'high',
              type: 'skill_gap',
              title: `Coach on ${weakest[0].name}`,
              detail: `Averaging ${weakest[0].avgScore}/100 — well below team threshold. Focus 1:1 coaching here.`,
              metric: weakest[0].avgScore
            })
          } else if (weakest.length > 0 && weakest[0].avgScore < 65) {
            coachingActions.push({
              priority: 'medium',
              type: 'skill_gap',
              title: `Develop ${weakest[0].name}`,
              detail: `Averaging ${weakest[0].avgScore}/100 — room for improvement. Assign targeted practice scenarios.`,
              metric: weakest[0].avgScore
            })
          }

          // Action: declining skills
          for (const d of declining) {
            coachingActions.push({
              priority: 'high',
              type: 'regression',
              title: `${d.name} declining`,
              detail: `Recent average ${d.recentAvg} vs overall ${d.avgScore} (${d.trend > 0 ? '+' : ''}${d.trend}). May be getting complacent or facing new challenges.`,
              metric: d.trend
            })
          }

          // Action: practice frequency
          if (daysSinceLastPractice > 14) {
            coachingActions.push({
              priority: 'high',
              type: 'engagement',
              title: 'Inactive — no recent practice',
              detail: `Last practiced ${daysSinceLastPractice} days ago. Re-engage with a structured practice schedule.`,
              metric: daysSinceLastPractice
            })
          } else if (sessionsPerWeek < 1 && totalSessions > 1) {
            coachingActions.push({
              priority: 'medium',
              type: 'engagement',
              title: 'Low practice frequency',
              detail: `Averaging ${sessionsPerWeek} sessions/week. Reps who practice 2+ times/week show stronger deal outcomes.`,
              metric: sessionsPerWeek
            })
          }

          // Action: deals without practice
          if (hasCrm && uniqueDeals.length === 0 && totalSessions > 0) {
            coachingActions.push({
              priority: 'medium',
              type: 'deal_prep',
              title: 'No deal-tagged practice',
              detail: 'Practice sessions aren\'t linked to CRM deals. Encourage tagging sessions to active deals for better preparation.',
              metric: 0
            })
          }

          // Action: improvement stall
          if (totalSessions >= 5 && Math.abs(improvementVelocity) < 3) {
            coachingActions.push({
              priority: 'medium',
              type: 'plateau',
              title: 'Score plateau',
              detail: `Improvement velocity is flat (${improvementVelocity > 0 ? '+' : ''}${improvementVelocity} over last 5 vs first 5). Try varying persona difficulty or focus areas.`,
              metric: improvementVelocity
            })
          }

          // Action: ready for advancement
          if (avgScore >= 75 && improvementVelocity >= 5) {
            coachingActions.push({
              priority: 'positive',
              type: 'advancement',
              title: 'Ready for higher difficulty',
              detail: `Strong ${avgScore} avg with +${improvementVelocity} improvement. Consider harder personas or advanced scenarios.`,
              metric: avgScore
            })
          }

          // Sort coaching actions by priority
          const priorityOrder = { high: 0, medium: 1, positive: 2 }
          coachingActions.sort((a, b) => (priorityOrder[a.priority] ?? 3) - (priorityOrder[b.priority] ?? 3))

          // Overall coaching status
          let coachingStatus = 'on_track'
          if (coachingActions.some(a => a.priority === 'high')) coachingStatus = 'needs_attention'
          if (daysSinceLastPractice > 21) coachingStatus = 'at_risk'
          if (avgScore >= 75 && improvementVelocity >= 5 && !coachingActions.some(a => a.priority === 'high')) coachingStatus = 'excelling'

          repScorecards.push({
            email,
            name: email.split('@')[0],
            totalSessions,
            avgScore,
            latestScore,
            improvementVelocity,
            sessionsPerWeek,
            daysSinceLastPractice,
            dimensionScores,
            weakest,
            strongest,
            declining,
            grades,
            dealsPracticed: uniqueDeals.length,
            coachingStatus,
            coachingActions
          })
        }

        // Sort: needs_attention first, then at_risk, then on_track, then excelling
        const statusOrder = { at_risk: 0, needs_attention: 1, on_track: 2, excelling: 3 }
        repScorecards.sort((a, b) => (statusOrder[a.coachingStatus] ?? 2) - (statusOrder[b.coachingStatus] ?? 2))

        // --- Team summary ---
        const teamAvgScore = Math.round(repScorecards.reduce((sum, r) => sum + r.avgScore, 0) / repScorecards.length)
        const teamTotalSessions = allSessions.length
        const repsNeedingAttention = repScorecards.filter(r => r.coachingStatus === 'needs_attention' || r.coachingStatus === 'at_risk').length
        const repsExcelling = repScorecards.filter(r => r.coachingStatus === 'excelling').length
        const teamWeakestDim = (() => {
          const dimTotals = {}; const dimN = {}
          for (const r of repScorecards) {
            for (const d of r.dimensionScores) {
              if (!dimTotals[d.key]) { dimTotals[d.key] = 0; dimN[d.key] = 0 }
              dimTotals[d.key] += d.avgScore
              dimN[d.key]++
            }
          }
          let weakest = null; let weakestAvg = Infinity
          for (const k of Object.keys(dimTotals)) {
            const avg = Math.round(dimTotals[k] / dimN[k])
            if (avg < weakestAvg) { weakestAvg = avg; weakest = { key: k, name: criteria.find(c => c.key === k)?.name || k, avgScore: avg } }
          }
          return weakest
        })()

        const teamSummary = {
          totalReps: repScorecards.length,
          teamAvgScore,
          teamTotalSessions,
          repsNeedingAttention,
          repsExcelling,
          teamWeakestDimension: teamWeakestDim
        }

        return handleCORS(NextResponse.json({
          orgId,
          range,
          hasCrm,
          totalSessions: allSessions.length,
          repScorecards,
          teamSummary,
          criteria
        }))
      } catch (error) {
        console.error('Coaching analytics error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load coaching analytics." }, { status: 500 }
        ))
      }
    }

    // GET /api/analytics/benchmarks — Team Benchmarks & Comparisons
    //
    // Manager-only. Computes percentile rankings per scoring dimension
    // across the org, team-wide distribution curves, top/bottom performers,
    // and a leaderboard sorted by composite score.
    //
    // Query params:
    //   ?range=30|60|90|180|all  — lookback window in days (default 90)
    if (route === '/analytics/benchmarks' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden — manager role required" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const url = new URL(request.url)
        const range = parseInt(url.searchParams.get('range') || '90', 10)

        const db = await getDb()
        const rl = await enforceRateLimit(request, db, `analytics:${authedUser.id}`, 'admin')
        if (rl) return handleCORS(rl)

        const criteria = await getCriteriaForOrg(orgId)
        const DIMENSION_KEYS = criteria.map(c => c.key)

        // Build session query
        const sessionQuery = { orgId }
        if (range && range !== 0 && !isNaN(range)) {
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - range)
          sessionQuery.createdAt = { $gte: cutoff.toISOString() }
        }

        const allSessions = await db.collection('sessions')
          .find(sessionQuery)
          .sort({ createdAt: 1 })
          .limit(50000)
          .maxTimeMS(HEAVY_QUERY_TIMEOUT_MS).toArray()

        if (!allSessions.length) {
          return handleCORS(NextResponse.json({
            orgId, range, totalSessions: 0,
            leaderboard: [], dimensionBenchmarks: [], distribution: [],
            teamOverall: null, criteria
          }))
        }

        // --- Group sessions by rep ---
        const repMap = {}
        for (const s of allSessions) {
          if (!repMap[s.userEmail]) repMap[s.userEmail] = []
          repMap[s.userEmail].push(s)
        }

        const repEmails = Object.keys(repMap)
        const totalReps = repEmails.length

        // --- Compute per-rep stats ---
        const repStats = repEmails.map(email => {
          const sessions = repMap[email]
          sessions.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))

          const scores = sessions.map(s => s.finalScore || 0)
          const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
          const latestScore = scores[scores.length - 1]
          const bestScore = Math.max(...scores)

          // Dimension averages for this rep
          const dimAvgs = {}
          for (const k of DIMENSION_KEYS) {
            const dimScores = sessions
              .filter(s => s.dimensions && typeof s.dimensions[k] === 'number')
              .map(s => s.dimensions[k])
            dimAvgs[k] = dimScores.length > 0
              ? Math.round(dimScores.reduce((a, b) => a + b, 0) / dimScores.length)
              : null
          }

          // Improvement velocity: last 5 avg vs first 5 avg
          const first5 = scores.slice(0, Math.min(5, Math.ceil(scores.length / 2)))
          const last5 = scores.slice(-Math.min(5, Math.ceil(scores.length / 2)))
          const first5Avg = Math.round(first5.reduce((a, b) => a + b, 0) / first5.length)
          const last5Avg = Math.round(last5.reduce((a, b) => a + b, 0) / last5.length)
          const velocity = last5Avg - first5Avg

          // Practice frequency
          const firstDate = new Date(sessions[0].createdAt)
          const lastDate = new Date(sessions[sessions.length - 1].createdAt)
          const weekSpan = Math.max(1, (lastDate - firstDate) / (7 * 24 * 60 * 60 * 1000))
          const sessionsPerWeek = Math.round((sessions.length / weekSpan) * 10) / 10

          return {
            email,
            totalSessions: sessions.length,
            avgScore,
            latestScore,
            bestScore,
            velocity,
            sessionsPerWeek,
            dimensionAvgs: dimAvgs,
            lastPracticed: sessions[sessions.length - 1].createdAt
          }
        })

        // --- Percentile rankings ---
        // For each dimension and overall score, compute percentile for each rep
        // Percentile = (number of reps with lower score / total reps) * 100
        function computePercentile(values, targetValue) {
          const below = values.filter(v => v < targetValue).length
          return Math.round((below / values.length) * 100)
        }

        const allAvgScores = repStats.map(r => r.avgScore)
        for (const rep of repStats) {
          rep.overallPercentile = computePercentile(allAvgScores, rep.avgScore)
          rep.dimensionPercentiles = {}
          for (const k of DIMENSION_KEYS) {
            const dimValues = repStats.filter(r => r.dimensionAvgs[k] != null).map(r => r.dimensionAvgs[k])
            if (rep.dimensionAvgs[k] != null && dimValues.length > 1) {
              rep.dimensionPercentiles[k] = computePercentile(dimValues, rep.dimensionAvgs[k])
            } else {
              rep.dimensionPercentiles[k] = null
            }
          }
        }

        // --- Leaderboard (sorted by avgScore descending, with rank) ---
        const leaderboard = repStats
          .sort((a, b) => b.avgScore - a.avgScore)
          .map((rep, i) => ({
            rank: i + 1,
            email: rep.email,
            avgScore: rep.avgScore,
            latestScore: rep.latestScore,
            bestScore: rep.bestScore,
            totalSessions: rep.totalSessions,
            velocity: rep.velocity,
            sessionsPerWeek: rep.sessionsPerWeek,
            overallPercentile: rep.overallPercentile,
            dimensionAvgs: rep.dimensionAvgs,
            dimensionPercentiles: rep.dimensionPercentiles,
            lastPracticed: rep.lastPracticed
          }))

        // --- Dimension Benchmarks (team-wide stats per dimension) ---
        const dimensionBenchmarks = DIMENSION_KEYS.map(k => {
          const values = repStats
            .filter(r => r.dimensionAvgs[k] != null)
            .map(r => r.dimensionAvgs[k])
            .sort((a, b) => a - b)

          if (values.length === 0) return { key: k, name: criteria.find(c => c.key === k)?.name || k, stats: null }

          const sum = values.reduce((a, b) => a + b, 0)
          const avg = Math.round(sum / values.length)
          const median = values.length % 2 === 0
            ? Math.round((values[values.length / 2 - 1] + values[values.length / 2]) / 2)
            : values[Math.floor(values.length / 2)]
          const min = values[0]
          const max = values[values.length - 1]
          const p25 = values[Math.floor(values.length * 0.25)] || min
          const p75 = values[Math.floor(values.length * 0.75)] || max

          // Top and bottom reps for this dimension
          const sortedByDim = repStats
            .filter(r => r.dimensionAvgs[k] != null)
            .sort((a, b) => b.dimensionAvgs[k] - a.dimensionAvgs[k])
          const topRep = sortedByDim[0]
          const bottomRep = sortedByDim[sortedByDim.length - 1]

          return {
            key: k,
            name: criteria.find(c => c.key === k)?.name || k,
            stats: { avg, median, min, max, p25, p75, count: values.length },
            topPerformer: topRep ? { email: topRep.email, score: topRep.dimensionAvgs[k] } : null,
            bottomPerformer: bottomRep ? { email: bottomRep.email, score: bottomRep.dimensionAvgs[k] } : null
          }
        })

        // --- Score Distribution (histogram buckets for overall scores) ---
        const buckets = [
          { label: '0-20', min: 0, max: 20 },
          { label: '21-40', min: 21, max: 40 },
          { label: '41-60', min: 41, max: 60 },
          { label: '61-80', min: 61, max: 80 },
          { label: '81-100', min: 81, max: 100 }
        ]
        const distribution = buckets.map(b => ({
          label: b.label,
          count: repStats.filter(r => r.avgScore >= b.min && r.avgScore <= b.max).length
        }))

        // --- Team Overall Summary ---
        const teamAvgScore = Math.round(allAvgScores.reduce((a, b) => a + b, 0) / allAvgScores.length)
        const teamDimAvgs = {}
        for (const k of DIMENSION_KEYS) {
          const vals = repStats.filter(r => r.dimensionAvgs[k] != null).map(r => r.dimensionAvgs[k])
          teamDimAvgs[k] = vals.length > 0 ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null
        }

        // Best/weakest dimension team-wide
        let teamWeakest = null, teamStrongest = null, minTeam = Infinity, maxTeam = -1
        for (const k of DIMENSION_KEYS) {
          if (teamDimAvgs[k] != null) {
            if (teamDimAvgs[k] < minTeam) { minTeam = teamDimAvgs[k]; teamWeakest = k }
            if (teamDimAvgs[k] > maxTeam) { maxTeam = teamDimAvgs[k]; teamStrongest = k }
          }
        }

        const teamOverall = {
          totalReps,
          totalSessions: allSessions.length,
          avgScore: teamAvgScore,
          dimensionAvgs: teamDimAvgs,
          weakestDimension: teamWeakest,
          strongestDimension: teamStrongest,
          avgVelocity: Math.round(repStats.reduce((a, r) => a + r.velocity, 0) / repStats.length),
          avgSessionsPerWeek: Math.round(repStats.reduce((a, r) => a + r.sessionsPerWeek, 0) / repStats.length * 10) / 10
        }

        return handleCORS(NextResponse.json({
          orgId,
          range,
          totalSessions: allSessions.length,
          leaderboard,
          dimensionBenchmarks,
          distribution,
          teamOverall,
          criteria
        }))
      } catch (error) {
        console.error('Benchmarks analytics error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load benchmark analytics." }, { status: 500 }
        ))
      }
    }

    // GET /api/analytics/correlation — Practice-to-Revenue Correlation (Sprint 88)
    //
    // THE MOAT. This endpoint proves that practice moved revenue by comparing
    // practiced deals (tagged with crmDealId) against ALL deals from CRM.
    // Key metrics: win rate lift, time-to-close impact, score-to-outcome
    // correlation, practice intensity impact, and exportable ROI summary.
    //
    // Query params:
    //   ?range=30|60|90|180|all  — lookback window in days (default 90)
    //   ?format=json|csv        — response format (default json, csv for export)
    if (route === '/analytics/correlation' && method === 'GET') {
      try {
        const authedUser = await getAuthedUser()
        if (!authedUser) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        if (authedUser.role !== 'manager') {
          return handleCORS(NextResponse.json({ error: "Forbidden — manager role required" }, { status: 403 }))
        }
        const orgId = authedUser.orgId
        if (!orgId) return handleCORS(NextResponse.json(
          { error: "Unable to determine organization from account email" }, { status: 400 }
        ))

        const workspaceId = authedUser.workspaceId
        const url = new URL(request.url)
        const range = parseInt(url.searchParams.get('range') || '90', 10)
        const format = url.searchParams.get('format') || 'json'

        const db = await getDb()
        const rl = await enforceRateLimit(request, db, `analytics:${authedUser.id}`, 'admin')
        if (rl) return handleCORS(rl)

        const criteria = await getCriteriaForOrg(orgId)
        const DIMENSION_KEYS = criteria.map(c => c.key)

        // Fetch workspace CRM settings
        const wsDoc = workspaceId ? await dbQuery('workspaceSettings', { _id: workspaceId }, { one: true, label: 'leaderboard.crm.settings' }) : null
        const adapter = getCrmAdapter(wsDoc?.crm?.provider)
        const hasCrm = !!(adapter && wsDoc?.crm?.creds)

        // Build session query
        const sessionQuery = { orgId }
        if (range && range !== 0 && !isNaN(range)) {
          const cutoff = new Date()
          cutoff.setDate(cutoff.getDate() - range)
          sessionQuery.createdAt = { $gte: cutoff.toISOString() }
        }

        const allSessions = await db.collection('sessions')
          .find(sessionQuery)
          .sort({ createdAt: 1 })
          .limit(50000)
          .maxTimeMS(HEAVY_QUERY_TIMEOUT_MS).toArray()

        if (!allSessions.length) {
          return handleCORS(NextResponse.json({
            orgId, range, hasCrm,
            correlation: null,
            message: 'No sessions found in this time range.'
          }))
        }

        // Split sessions into deal-tagged vs untagged
        const taggedSessions = allSessions.filter(s => s.crmDealId)
        const untaggedSessions = allSessions.filter(s => !s.crmDealId)

        // Group tagged sessions by deal
        const dealMap = {}
        for (const s of taggedSessions) {
          if (!dealMap[s.crmDealId]) {
            dealMap[s.crmDealId] = {
              dealId: s.crmDealId,
              dealName: s.crmDealName || s.crmDealId,
              sessions: [],
              reps: new Set(),
              scores: []
            }
          }
          dealMap[s.crmDealId].sessions.push(s)
          dealMap[s.crmDealId].reps.add(s.userEmail)
          if (s.finalScore) dealMap[s.crmDealId].scores.push(s.finalScore)
        }

        // Fetch ALL deals from CRM (not just practiced ones)
        let allCrmDeals = [] // { dealId, stage, amount, closeDate, won, lost, open, createdAt }
        let practicedDealOutcomes = {} // dealId -> outcome
        if (hasCrm) {
          try {
            const sampleEmail = taggedSessions.length > 0 ? taggedSessions[0].userEmail : allSessions[0].userEmail
            if (sampleEmail) {
              const sess = await openCrmSession(adapter, fetch, wsDoc.crm.creds, workspaceId, sampleEmail)
              if (sess.ok) {
                const labels = await adapter.stageLabels(fetch, sess.ctx)

                // Fetch all org deals from CRM by querying each unique rep's deals
                // listDeals expects a string ownerId, not an object — aggregate across all reps
                try {
                  const uniqueEmails = [...new Set(allSessions.map(s => s.userEmail).filter(Boolean))]
                  const seenDealIds = new Set()
                  for (const repEmail of uniqueEmails.slice(0, 20)) {
                    try {
                      const repSess = await openCrmSession(adapter, fetch, wsDoc.crm.creds, workspaceId, repEmail)
                      if (!repSess.ok) continue
                      const repDeals = await adapter.listDeals(fetch, repSess.ctx, repSess.ctx.ownerId || repEmail, 100)
                      if (repDeals.ok && repDeals.deals) {
                        for (const d of repDeals.deals) {
                          if (seenDealIds.has(d.id)) continue
                          seenDealIds.add(d.id)
                          const stageName = labels[d.stage] || d.stage || ''
                          const isWon = /closed[\s-]*won|won/i.test(stageName)
                          const isLost = /closed[\s-]*lost|lost/i.test(stageName)
                          allCrmDeals.push({
                            dealId: d.id,
                            dealName: d.name || d.id,
                            stage: stageName,
                            amount: d.amount || 0,
                            closeDate: d.closeDate || null,
                            createdAt: d.createdAt || null,
                            won: isWon,
                            lost: isLost,
                            open: !isWon && !isLost
                          })
                        }
                      }
                    } catch { /* skip this rep */ }
                  }
                } catch (listErr) {
                  console.warn('[analytics/correlation] listDeals failed:', listErr?.message)
                }

                // Fetch outcomes for practiced deals specifically
                const dealIds = Object.keys(dealMap).slice(0, 50)
                const outcomes = await Promise.allSettled(
                  dealIds.map(async (dealId) => {
                    try {
                      const got = await adapter.getDeal(fetch, sess.ctx, dealId)
                      if (got.ok && got.deal) {
                        const stageName = labels[got.deal.stage] || got.deal.stage || ''
                        const isWon = /closed[\s-]*won|won/i.test(stageName)
                        const isLost = /closed[\s-]*lost|lost/i.test(stageName)
                        return {
                          dealId,
                          stage: stageName,
                          amount: got.deal.amount || 0,
                          closeDate: got.deal.closeDate || null,
                          createdAt: got.deal.createdAt || null,
                          won: isWon,
                          lost: isLost,
                          open: !isWon && !isLost
                        }
                      }
                    } catch { /* skip */ }
                    return null
                  })
                )
                for (const r of outcomes) {
                  if (r.status === 'fulfilled' && r.value) {
                    practicedDealOutcomes[r.value.dealId] = r.value
                  }
                }
              }
            }
          } catch (crmErr) {
            console.warn('[analytics/correlation] CRM lookup failed:', crmErr?.message)
          }
        }

        // --- CORRELATION ANALYSIS ---

        // 1. Win Rate Comparison: practiced vs all deals
        const practicedDealsWithOutcome = Object.keys(dealMap)
          .map(id => practicedDealOutcomes[id])
          .filter(d => d && (d.won || d.lost))
        const practicedWon = practicedDealsWithOutcome.filter(d => d.won)
        const practicedLost = practicedDealsWithOutcome.filter(d => d.lost)
        const practicedWinRate = practicedDealsWithOutcome.length > 0
          ? Math.round((practicedWon.length / practicedDealsWithOutcome.length) * 100)
          : null

        const allDealsWithOutcome = allCrmDeals.filter(d => d.won || d.lost)
        const allWon = allDealsWithOutcome.filter(d => d.won)
        const allWinRate = allDealsWithOutcome.length > 0
          ? Math.round((allWon.length / allDealsWithOutcome.length) * 100)
          : null

        // Unpracticed = all deals minus practiced deals
        const practicedDealIds = new Set(Object.keys(dealMap))
        const unpracticedDealsWithOutcome = allDealsWithOutcome.filter(d => !practicedDealIds.has(d.dealId))
        const unpracticedWon = unpracticedDealsWithOutcome.filter(d => d.won)
        const unpracticedWinRate = unpracticedDealsWithOutcome.length > 0
          ? Math.round((unpracticedWon.length / unpracticedDealsWithOutcome.length) * 100)
          : null

        const winRateLift = (practicedWinRate !== null && unpracticedWinRate !== null)
          ? practicedWinRate - unpracticedWinRate
          : null

        // 2. Time-to-Close Impact
        // For deals with both createdAt and closeDate, compare avg days-to-close
        function daysToClose(deal) {
          if (!deal.createdAt || !deal.closeDate) return null
          const created = new Date(deal.createdAt)
          const closed = new Date(deal.closeDate)
          const diff = (closed - created) / (1000 * 60 * 60 * 24)
          return diff >= 0 ? Math.round(diff) : null
        }

        const practicedCloseDays = practicedWon.map(daysToClose).filter(d => d !== null)
        const unpracticedCloseDays = unpracticedWon.map(daysToClose).filter(d => d !== null)
        const avgPracticedClose = practicedCloseDays.length > 0
          ? Math.round(practicedCloseDays.reduce((a, b) => a + b, 0) / practicedCloseDays.length)
          : null
        const avgUnpracticedClose = unpracticedCloseDays.length > 0
          ? Math.round(unpracticedCloseDays.reduce((a, b) => a + b, 0) / unpracticedCloseDays.length)
          : null
        const closeTimeDiff = (avgPracticedClose !== null && avgUnpracticedClose !== null)
          ? avgUnpracticedClose - avgPracticedClose // positive = practiced closes faster
          : null

        // 3. Deal Size Impact
        const avgPracticedDealSize = practicedWon.length > 0
          ? Math.round(practicedWon.reduce((s, d) => s + (d.amount || 0), 0) / practicedWon.length)
          : null
        const avgUnpracticedDealSize = unpracticedWon.length > 0
          ? Math.round(unpracticedWon.reduce((s, d) => s + (d.amount || 0), 0) / unpracticedWon.length)
          : null
        const dealSizeLift = (avgPracticedDealSize !== null && avgUnpracticedDealSize !== null && avgUnpracticedDealSize > 0)
          ? Math.round(((avgPracticedDealSize - avgUnpracticedDealSize) / avgUnpracticedDealSize) * 100)
          : null

        // 4. Score-to-Outcome Correlation
        // Group practiced deals by score bracket and show win rate per bracket
        const scoreBrackets = [
          { label: '0–40', min: 0, max: 40, deals: [], wonCount: 0 },
          { label: '40–60', min: 40, max: 60, deals: [], wonCount: 0 },
          { label: '60–80', min: 60, max: 80, deals: [], wonCount: 0 },
          { label: '80–100', min: 80, max: 101, deals: [], wonCount: 0 }
        ]
        for (const [dealId, deal] of Object.entries(dealMap)) {
          const outcome = practicedDealOutcomes[dealId]
          if (!outcome || (!outcome.won && !outcome.lost)) continue
          const avgScore = deal.scores.length > 0
            ? deal.scores.reduce((a, b) => a + b, 0) / deal.scores.length
            : 0
          for (const bracket of scoreBrackets) {
            if (avgScore >= bracket.min && avgScore < bracket.max) {
              bracket.deals.push({ dealId, avgScore, won: outcome.won })
              if (outcome.won) bracket.wonCount++
              break
            }
          }
        }
        const scoreCorrelation = scoreBrackets.map(b => ({
          bracket: b.label,
          totalDeals: b.deals.length,
          wonDeals: b.wonCount,
          winRate: b.deals.length > 0 ? Math.round((b.wonCount / b.deals.length) * 100) : null
        }))

        // 5. Practice Intensity Impact
        // Group practiced deals by session count and show win rate
        const intensityBuckets = [
          { label: '1 session', min: 1, max: 1, deals: [], wonCount: 0 },
          { label: '2–3 sessions', min: 2, max: 3, deals: [], wonCount: 0 },
          { label: '4–6 sessions', min: 4, max: 6, deals: [], wonCount: 0 },
          { label: '7+ sessions', min: 7, max: 999, deals: [], wonCount: 0 }
        ]
        for (const [dealId, deal] of Object.entries(dealMap)) {
          const outcome = practicedDealOutcomes[dealId]
          if (!outcome || (!outcome.won && !outcome.lost)) continue
          const count = deal.sessions.length
          for (const bucket of intensityBuckets) {
            if (count >= bucket.min && count <= bucket.max) {
              bucket.deals.push({ dealId, sessionCount: count, won: outcome.won })
              if (outcome.won) bucket.wonCount++
              break
            }
          }
        }
        const practiceIntensity = intensityBuckets.map(b => ({
          bucket: b.label,
          totalDeals: b.deals.length,
          wonDeals: b.wonCount,
          winRate: b.deals.length > 0 ? Math.round((b.wonCount / b.deals.length) * 100) : null
        }))

        // 6. Per-dimension impact — which skills correlate most with winning
        const dimensionImpact = []
        for (const dimKey of DIMENSION_KEYS) {
          const wonScores = []
          const lostScores = []
          for (const [dealId, deal] of Object.entries(dealMap)) {
            const outcome = practicedDealOutcomes[dealId]
            if (!outcome || (!outcome.won && !outcome.lost)) continue
            // Get average dimension score across all sessions for this deal
            const dimScores = deal.sessions
              .map(s => s.dimensions?.[dimKey])
              .filter(v => typeof v === 'number')
            if (dimScores.length === 0) continue
            const avg = dimScores.reduce((a, b) => a + b, 0) / dimScores.length
            if (outcome.won) wonScores.push(avg)
            else lostScores.push(avg)
          }
          const avgWon = wonScores.length > 0
            ? Math.round(wonScores.reduce((a, b) => a + b, 0) / wonScores.length)
            : null
          const avgLost = lostScores.length > 0
            ? Math.round(lostScores.reduce((a, b) => a + b, 0) / lostScores.length)
            : null
          const dimLabel = criteria.find(c => c.key === dimKey)?.name || dimKey
          dimensionImpact.push({
            dimension: dimKey,
            label: dimLabel,
            avgScoreWonDeals: avgWon,
            avgScoreLostDeals: avgLost,
            scoreDiff: (avgWon !== null && avgLost !== null) ? avgWon - avgLost : null
          })
        }
        // Sort by score diff descending (biggest impact first)
        dimensionImpact.sort((a, b) => (b.scoreDiff || 0) - (a.scoreDiff || 0))

        // 7. ROI Summary — the executive slide
        const totalPracticedRevenue = practicedWon.reduce((s, d) => s + (d.amount || 0), 0)
        const totalUnpracticedRevenue = unpracticedWon.reduce((s, d) => s + (d.amount || 0), 0)

        const roiSummary = {
          totalPracticedRevenue,
          totalUnpracticedRevenue,
          practicedWinRate,
          unpracticedWinRate,
          winRateLift,
          avgPracticedClose,
          avgUnpracticedClose,
          closeTimeDiff,
          avgPracticedDealSize,
          avgUnpracticedDealSize,
          dealSizeLift,
          totalPracticedDeals: Object.keys(dealMap).length,
          totalCrmDeals: allCrmDeals.length,
          totalSessions: allSessions.length,
          dealTaggedSessions: taggedSessions.length,
          mostImpactfulDimension: dimensionImpact.length > 0 ? dimensionImpact[0] : null
        }

        // 8. Generate narrative insights
        const correlationInsights = []

        if (winRateLift !== null && winRateLift > 0) {
          correlationInsights.push({
            type: 'win_rate_lift',
            severity: winRateLift >= 15 ? 'positive' : winRateLift >= 5 ? 'neutral' : 'neutral',
            title: `${winRateLift}pp higher win rate on practiced deals`,
            detail: `Deals where reps practiced beforehand won at ${practicedWinRate}% vs ${unpracticedWinRate}% for unpracticed deals — a ${winRateLift} percentage-point lift.`,
            metric: winRateLift
          })
        } else if (winRateLift !== null && winRateLift <= 0) {
          correlationInsights.push({
            type: 'win_rate_lift',
            severity: 'neutral',
            title: 'Practiced deals not yet showing win rate lift',
            detail: `Practiced deals: ${practicedWinRate}% win rate vs unpracticed: ${unpracticedWinRate}%. More data may be needed to show correlation.`,
            metric: winRateLift
          })
        }

        if (closeTimeDiff !== null && closeTimeDiff > 0) {
          correlationInsights.push({
            type: 'time_to_close',
            severity: 'positive',
            title: `Practiced deals close ${closeTimeDiff} days faster`,
            detail: `Average time-to-close: ${avgPracticedClose} days (practiced) vs ${avgUnpracticedClose} days (unpracticed).`,
            metric: closeTimeDiff
          })
        }

        if (dealSizeLift !== null && dealSizeLift > 0) {
          correlationInsights.push({
            type: 'deal_size',
            severity: 'positive',
            title: `${dealSizeLift}% larger deal sizes when practiced`,
            detail: `Average won deal size: $${(avgPracticedDealSize || 0).toLocaleString()} (practiced) vs $${(avgUnpracticedDealSize || 0).toLocaleString()} (unpracticed).`,
            metric: dealSizeLift
          })
        }

        if (dimensionImpact.length > 0 && dimensionImpact[0].scoreDiff !== null && dimensionImpact[0].scoreDiff > 0) {
          const top = dimensionImpact[0]
          correlationInsights.push({
            type: 'dimension_impact',
            severity: 'positive',
            title: `${top.label} is the #1 skill that predicts deal wins`,
            detail: `Won deals averaged ${top.avgScoreWonDeals} in ${top.label} vs ${top.avgScoreLostDeals} for lost deals — a ${top.scoreDiff}-point gap.`,
            metric: top.scoreDiff
          })
        }

        // Score bracket insight
        const highScoreBracket = scoreCorrelation.find(b => b.bracket === '80–100')
        const lowScoreBracket = scoreCorrelation.find(b => b.bracket === '0–40')
        if (highScoreBracket && lowScoreBracket && highScoreBracket.winRate !== null && lowScoreBracket.winRate !== null) {
          const diff = highScoreBracket.winRate - lowScoreBracket.winRate
          if (diff > 0) {
            correlationInsights.push({
              type: 'score_outcome',
              severity: 'positive',
              title: `High scorers (80+) win ${diff}pp more than low scorers (<40)`,
              detail: `Win rate by practice score: 80+ = ${highScoreBracket.winRate}%, <40 = ${lowScoreBracket.winRate}%. Practice scores predict deal outcomes.`,
              metric: diff
            })
          }
        }

        const correlationData = {
          orgId,
          range,
          hasCrm,
          roiSummary,
          winRateComparison: {
            practiced: { deals: practicedDealsWithOutcome.length, won: practicedWon.length, winRate: practicedWinRate },
            unpracticed: { deals: unpracticedDealsWithOutcome.length, won: unpracticedWon.length, winRate: unpracticedWinRate },
            all: { deals: allDealsWithOutcome.length, won: allWon.length, winRate: allWinRate },
            lift: winRateLift
          },
          timeToClose: {
            practicedAvgDays: avgPracticedClose,
            unpracticedAvgDays: avgUnpracticedClose,
            difference: closeTimeDiff
          },
          dealSizeImpact: {
            practicedAvg: avgPracticedDealSize,
            unpracticedAvg: avgUnpracticedDealSize,
            liftPercent: dealSizeLift
          },
          scoreCorrelation,
          practiceIntensity,
          dimensionImpact,
          insights: correlationInsights
        }

        // CSV export
        if (format === 'csv') {
          const csvLines = [
            'Metric,Practiced,Unpracticed,Lift',
            `Win Rate,${practicedWinRate ?? ''}%,${unpracticedWinRate ?? ''}%,${winRateLift !== null ? winRateLift + 'pp' : ''}`,
            `Avg Days to Close,${avgPracticedClose ?? ''},${avgUnpracticedClose ?? ''},${closeTimeDiff !== null ? closeTimeDiff + ' days faster' : ''}`,
            `Avg Deal Size,$${avgPracticedDealSize ?? ''},$${avgUnpracticedDealSize ?? ''},${dealSizeLift !== null ? dealSizeLift + '%' : ''}`,
            `Total Revenue,$${totalPracticedRevenue},$${totalUnpracticedRevenue},`,
            `Total Deals,${Object.keys(dealMap).length},${unpracticedDealsWithOutcome.length + (allCrmDeals.filter(d => d.open && !practicedDealIds.has(d.dealId)).length)},`,
            '',
            'Score Bracket,Deals,Won,Win Rate',
            ...scoreCorrelation.map(b => `${b.bracket},${b.totalDeals},${b.wonDeals},${b.winRate !== null ? b.winRate + '%' : ''}`),
            '',
            'Practice Intensity,Deals,Won,Win Rate',
            ...practiceIntensity.map(b => `${b.bucket},${b.totalDeals},${b.wonDeals},${b.winRate !== null ? b.winRate + '%' : ''}`),
            '',
            'Dimension,Avg Score (Won),Avg Score (Lost),Gap',
            ...dimensionImpact.map(d => `${d.label},${d.avgScoreWonDeals ?? ''},${d.avgScoreLostDeals ?? ''},${d.scoreDiff ?? ''}`)
          ]
          const csvContent = csvLines.join('\n')
          return handleCORS(new NextResponse(csvContent, {
            status: 200,
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition': `attachment; filename="repready-roi-report-${range}d.csv"`,
            }
          }))
        }

        return handleCORS(NextResponse.json(correlationData))
      } catch (error) {
        console.error('Correlation analytics error:', error)
        return handleCORS(NextResponse.json(
          { error: "Failed to load correlation analytics." }, { status: 500 }
        ))
      }
    }

    // GET /api/benchmark?persona=xxx — scoped to the authenticated user only
    if (route === '/benchmark' && method === 'GET') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }
        const url = new URL(request.url)
        const persona = sanitize(url.searchParams.get('persona'))
        const db = await getDb()
        const query = { userEmail: authedEmail }
        if (persona) query.persona = persona
        const bestSession = await db.collection('sessions')
          .find({ ...query, hostilityReached: { $exists: true, $ne: null } })
          .sort({ hostilityReached: -1 })
          .limit(1)
          .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()
        if (!bestSession.length || !bestSession[0].hostilityReached) {
          return handleCORS(NextResponse.json({ startingHostility: 40, hostilityLabel: 'Low' }))
        }
        const nextStart = Math.min(90, bestSession[0].hostilityReached + 5)
        let label = 'Low'
        if (nextStart >= 85) label = 'Extreme'
        else if (nextStart >= 70) label = 'High'
        else if (nextStart >= 55) label = 'Medium'
        return handleCORS(NextResponse.json({ startingHostility: nextStart, hostilityLabel: label }))
      } catch (error) {
        console.error('Benchmark error:', error)
        return handleCORS(NextResponse.json({ startingHostility: 40, hostilityLabel: 'Low' }))
      }
    }

    // Rep memory - POST /api/rep-memory
    // Most urgent of the four to authenticate: this endpoint triggers a billed
    // Gemini call, so a mismatched/spoofed userEmail is rejected outright rather
    // than silently substituted, per the explicit request body contract.
    if (route === '/rep-memory' && method === 'POST') {
      try {
        const authedEmail = await getAuthedEmail()
        if (!authedEmail) {
          return handleCORS(NextResponse.json({ error: "Unauthorized" }, { status: 401 }))
        }

        const body = sanitizeObject(await request.json())
        const { userEmail, persona } = body
        if (!userEmail || !persona) {
          return handleCORS(NextResponse.json({ hasHistory: false }, { status: 400 }))
        }
        if (userEmail.toLowerCase() !== authedEmail.toLowerCase()) {
          return handleCORS(NextResponse.json({ error: "Forbidden" }, { status: 403 }))
        }

        const db = await getDb()
        const sessions = await db.collection('sessions')
          .find({ userEmail, persona })
          .sort({ createdAt: -1 })
          .limit(5)
          .maxTimeMS(DEFAULT_QUERY_TIMEOUT_MS).toArray()

        if (sessions.length < 2) {
          return handleCORS(NextResponse.json({ hasHistory: false }))
        }

        const orgId = deriveLegacyOrgId(authedEmail)
        const criteria = await getCriteriaForOrg(orgId)

        const sessionLines = sessions.map(s => {
          const date = s.createdAt ? String(s.createdAt).slice(0, 10) : 'unknown date'
          let line = `${date}: score ${s.finalScore ?? 0}/100, grade ${s.grade || 'N/A'}, hostility ${s.hostilityReached ?? 0}%, status ${s.qualificationStatus || 'Unknown'}`
          if (s.dimensions) {
            const dims = criteria
              .filter(c => typeof s.dimensions[c.key] === 'number')
              .map(c => `${c.name.toLowerCase()} ${s.dimensions[c.key]}`)
              .join(', ')
            if (dims) line += `, dimensions: ${dims}`
          }
          return line
        }).join('\n')

        const prompt = `You are analyzing a sales rep's practice history.
Summarize their patterns in 3 sentences maximum for
their AI buyer opponent to use. Focus on:
what tactics they rely on, where they consistently fail,
what they haven't tried yet. Be specific with scores.
Sessions: ${sessionLines}`

        const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY
        if (!apiKey) {
          console.error('Rep memory error: GOOGLE_GENERATIVE_AI_API_KEY not set')
          return handleCORS(NextResponse.json({ hasHistory: false }))
        }

        let repHistory = ''
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              generationConfig: {
                maxOutputTokens: 300,
                temperature: 0.3,
              },
            }),
          })
          if (!response.ok) {
            const err = await response.text()
            console.error('Rep memory Gemini API error:', err)
            return handleCORS(NextResponse.json({ hasHistory: false }))
          }
          const data = await response.json()
          repHistory = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? ''
        } catch (geminiError) {
          console.error('Rep memory Gemini fetch error:', geminiError)
          return handleCORS(NextResponse.json({ hasHistory: false }))
        }

        if (!repHistory.trim()) {
          return handleCORS(NextResponse.json({ hasHistory: false }))
        }

        return handleCORS(NextResponse.json({ hasHistory: true, repHistory: repHistory.trim() }))
      } catch (error) {
        console.error('Rep memory error:', error)
        return handleCORS(NextResponse.json({ hasHistory: false }))
      }
    }

    // Route not found
    return handleCORS(NextResponse.json(
      { error: `Route ${route} not found` },
      { status: 404 }
    ))
  } catch (error) {
    console.error('API Error:', error)
    return handleCORS(NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    ))
  }
}

// Wraps handleRouteInternal so every response gets the real, per-request
// CORS origin decision applied last — see applyCorsOriginPolicy() above.
async function handleRoute(request, context) {
  const response = await handleRouteInternal(request, context)
  return applyCorsOriginPolicy(response, request)
}

// Export all HTTP methods
export const GET = handleRoute
export const POST = handleRoute
export const PUT = handleRoute
export const DELETE = handleRoute
export const PATCH = handleRoute
