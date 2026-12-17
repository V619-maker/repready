/**
 * Core scoring pipeline — extracted from route.js (Sprint 118).
 *
 * Two-call Gemini pipeline:
 *   1. scoreTranscript()          → combined analyst scoring (procurement + enablement + skill dimensions)
 *   2. generateExecutiveSummary() → executive review with evidence-grounded feedback
 *
 * Also exports the constants and helpers they depend on:
 *   PERSONA_CONTEXT, DEFAULT_CRITERIA, slugifyKey,
 *   getCriteriaForOrg, buildCombinedAnalystSchema, buildCombinedAnalystPrompt
 */

import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { generateObject } from 'ai'
import { z } from 'zod'
import { dbQuery } from '@/lib/db.mjs'
import { applyMarginTestedRule, MARGIN_TESTED_PROMPT } from '@/lib/marginDefense.mjs'
import { splitTranscriptIntoTurns, validateEvidence } from '@/lib/evidenceValidation.mjs'

// ── Constants ──────────────────────────────────────────────────────────────

/**
 * Buyer context keyed by persona so it generalizes past the old
 * richard/sandra binary. Priya/Rakesh have real buyer context matching
 * their ElevenLabs system prompts.
 */
export const PERSONA_CONTEXT = {
  richard: 'VP Procurement at a logistics firm. CFO-mandated 15% cost reduction. Anchors on price, threatens vendor consolidation, demands Net-90 terms.',
  sandra: 'IT Director at a financial firm. Blocks on SOC 2, SAML/SSO, and bandwidth. Polite but always has a blocker.',
  priya: 'VP Procurement at an NBFC in India. Warm, relationship-first negotiator who builds rapport before grinding on price. Prioritizes long-term vendor relationships and trust, but pushes hard for discounts once comfortable, often after the rep has let their guard down.',
  rakesh: 'AVP - Digital Transformation at a PSU-adjacent insurer in India. Genuinely curious and engaged with digital initiatives, broadly fluent in general SaaS evaluation territory (implementation, integration, security, ROI), but has no final sign-off authority. Never gives a firm yes or no; warmly defers real commitment to his organization\'s digital transformation committee.'
}

/**
 * Default 6-dimension rubric — reproduces the pre-customization scoring exactly
 * (same keys, names, and descriptions) so any org that never touches the new
 * Scoring Criteria settings sees zero behavior change.
 */
export const DEFAULT_CRITERIA = [
  { key: 'discoveryQuality', name: 'Discovery Quality', description: 'Did the rep ask the right questions before pitching. 0=no discovery at all, 100=excellent deep discovery' },
  { key: 'objectionHandling', name: 'Objection Handling', description: 'Did the rep validate objections before responding. 0=ignored objections, 100=acknowledged and reframed every objection' },
  { key: 'priceDefense', name: 'Price Defense', description: 'Did the rep hold firm on price. 0=caved immediately, 100=held firm and traded value for concessions' },
  { key: 'smeKnowledge', name: 'SME Knowledge', description: 'Did the rep demonstrate product and industry knowledge. 0=generic pitch, 100=specific credible expertise' },
  { key: 'communication', name: 'Communication', description: 'Clarity, pacing, and active listening. 0=rambling and unclear, 100=crisp concise and listened actively' },
  { key: 'emotionalResilience', name: 'Emotional Resilience', description: 'Did the rep stay composed under pressure. 0=crumbled immediately, 100=stayed calm and confident throughout' },
]

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Turns a manager-supplied criterion name into a safe object/JSON-schema key.
 * Falls back to a stable positional key on total collapse (e.g. a name that's
 * pure emoji/punctuation) so two odd names never silently collide.
 */
export function slugifyKey(name, index) {
  const slug = String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '')
    .replace(/^[A-Z0-9]/, (c) => c.toLowerCase())
  return slug || `criterion${index}`
}

/**
 * Looks up an org's custom scoring criteria; falls back to DEFAULT_CRITERIA
 * when the org has no orgCriteria doc or orgId is null/unresolvable.
 * This is the single source of truth every scoring code path reads through.
 */
export async function getCriteriaForOrg(orgId) {
  if (!orgId) {
    console.log('[getCriteriaForOrg] no orgId received — using DEFAULT_CRITERIA')
    return DEFAULT_CRITERIA
  }
  const doc = await dbQuery('orgCriteria', { _id: orgId }, { one: true, label: 'getCriteriaForOrg' })
  if (!doc || !Array.isArray(doc.criteria) || !doc.criteria.length) {
    console.log(`[getCriteriaForOrg] orgId="${orgId}" has no saved criteria doc — using DEFAULT_CRITERIA`)
    return DEFAULT_CRITERIA
  }
  console.log(`[getCriteriaForOrg] orgId="${orgId}" resolved ${doc.criteria.length} custom criteria: ${doc.criteria.map(c => c.key).join(', ')}`)
  return doc.criteria
}

/**
 * Builds the Zod schema for Gemini scoring with dynamic dimension fields.
 */
export function buildCombinedAnalystSchema(criteria) {
  const dimensionShape = {}
  for (const c of criteria) {
    dimensionShape[c.key] = z.number().min(0).max(100).describe(c.description)
  }
  return z.object({
    procurementScore: z.number().min(0).max(100).describe("Procurement score 0-100 based on margin defense and price discipline"),
    procurementReasoning: z.string().describe("2-3 sentences explaining the procurement score"),
    marginDefense: z.enum(['strong', 'moderate', 'weak', 'not_tested']).describe("How well the rep defended margins, or not_tested if price/discount/budget never came up"),
    discountedEarly: z.boolean().describe("Did the rep offer discounts before establishing value"),
    enablementScore: z.number().min(0).max(100).describe("Sales enablement score 0-100 based on call technique"),
    enablementReasoning: z.string().describe("2-3 sentences explaining the enablement score"),
    callControl: z.enum(['strong', 'moderate', 'weak']).describe("How well the rep controlled the call"),
    usedDiscovery: z.boolean().describe("Did the rep use discovery questions before pitching"),
    dimensions: z.object(dimensionShape).describe(`${criteria.length}-dimension skill scores`),
  })
}

/**
 * Builds the Gemini system prompt for Call 1 (combined analyst scoring).
 */
export function buildCombinedAnalystPrompt(transcript, personaContext, criteria) {
  const dimensionBullets = criteria.map(c => `- ${c.name}: ${c.description}`).join('\n')
  return `You are an elite B2B sales performance analyst. Evaluate this sales rep across two dimensions simultaneously: procurement/margin defense AND sales enablement/technique. Also score them across the following ${criteria.length} skill dimensions.

BUYER CONTEXT: ${personaContext}

PROCUREMENT SCORING — focus on:
HIGH SCORE: Postponed discount conversation, traded concessions for value, held firm on price, asked about budget before discussing numbers, uncovered cost of delay
LOW SCORE: Dropped price on first objection, offered verbal discounts before understanding budget, apologized for pricing, agreed to demands without counter-ask

ENABLEMENT SCORING — focus on (Challenger Sale + MEDDPICC):
HIGH SCORE: Acknowledged objections before responding, asked deep discovery questions, maintained control of next steps, reframed cost to business impact
LOW SCORE: Became defensive when pushed back, jumped to features without understanding objection, let buyer control the call, responded to every objection with a feature pitch

${MARGIN_TESTED_PROMPT}

SKILL DIMENSION SCORING:
${dimensionBullets}

TRANSCRIPT:
${transcript}

Be strict and realistic. Do not be generous.`
}

// ── Pipeline ────────────────────────────────────────────────────────────────

/**
 * CALL 1 — Combined analyst scoring.
 * Creates a Google Generative AI instance, calls generateObject with
 * gemini-2.5-flash, applies margin-tested rule, computes weighted score
 * (60% procurement + 40% enablement).
 *
 * All callers pass orgId derived server-side from an authenticated user's
 * own email domain — never client-supplied.
 */
export async function scoreTranscript(transcript, persona, orgId) {
  const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY })
  const personaContext = PERSONA_CONTEXT[persona] || 'Enterprise buyer evaluating a B2B software purchase.'
  const criteria = await getCriteriaForOrg(orgId)
  const result = await generateObject({
    model: google('gemini-2.5-flash'),
    schema: buildCombinedAnalystSchema(criteria),
    system: buildCombinedAnalystPrompt(transcript, personaContext, criteria),
    prompt: 'Evaluate this sales rep strictly and realistically across all dimensions.',
  })
  const analyst = applyMarginTestedRule(result.object)
  const weightedScore = Math.round((analyst.procurementScore * 0.6) + (analyst.enablementScore * 0.4))
  // Reference equality against the module-level constant is safe here — it's
  // the literal object getCriteriaForOrg returns on its fallback branch, never
  // a copy — and lets callers show whether this org's own criteria were
  // actually used without a second query.
  return { ...analyst, weightedScore, criteria, criteriaSource: criteria === DEFAULT_CRITERIA ? 'default' : 'custom', orgIdReceived: orgId || null }
}

/**
 * CALL 2 — Executive summarizer with evidence-grounded feedback.
 *
 * Evidence-grounded feedback: the three coaching fields
 * (whatYouDidRight/whatYouDidWrong/oneThingToFixNext) come with an additive
 * *Evidence sibling — {turnIndex, quote, gap, betterResponse} — so the UI
 * can show the actual transcript line behind the advice.
 *
 * Mechanical validation, not prompt-trust: the transcript is split into
 * ephemeral, request-scoped numbered turns (splitTranscriptIntoTurns())
 * purely so Gemini has stable indices to cite. Every returned evidence
 * object is then checked against validateEvidence() before it's returned.
 */
export async function generateExecutiveSummary(analyst, weightedScore, criteria, transcript) {
  const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY })

  const turns = splitTranscriptIntoTurns(transcript)
  const numberedTranscript = turns.map((turn, i) => `[${i}] ${turn}`).join('\n')

  const EvidenceSchema = z.object({
    turnIndex: z.number().int().min(0).describe("0-based index of the transcript turn (from the numbered list) this evidence is quoted from — must match one of the [N] markers shown"),
    quote: z.string().describe("The exact text quoted verbatim from that transcript turn. Copy it precisely — do not paraphrase, summarize, or invent it"),
    gap: z.string().describe("1-2 sentences explaining the specific gap (for a mistake) or strength (for a success) this exact quote demonstrates"),
    betterResponse: z.string().describe("The exact words the rep should say aloud at that point: first person, 1-3 spoken sentences, max 45 words, built from specifics the buyer actually said. Not advice about what to do — a line they can read out"),
  })

  const ExecutiveSchema = z.object({
    finalScore: z.number().min(0).max(100).describe("Weighted final score"),
    grade: z.enum(['A', 'B', 'C', 'D', 'F']).describe("Letter grade"),
    verdict: z.string().describe("One sentence executive verdict"),
    whatYouDidRight: z.string().describe("One specific thing the rep did well — max 20 words"),
    whatYouDidRightEvidence: EvidenceSchema,
    whatYouDidWrong: z.string().describe("One critical mistake — max 20 words"),
    whatYouDidWrongEvidence: EvidenceSchema,
    oneThingToFixNext: z.string().describe("One tactical fix for the next session — max 20 words"),
    oneThingToFixNextEvidence: EvidenceSchema,
  })

  const executiveResult = await generateObject({
    model: google('gemini-2.5-flash'),
    schema: ExecutiveSchema,
    prompt: `You are an executive sales performance reviewer. A combined analyst has scored this rep.

PROCUREMENT SCORE: ${analyst.procurementScore}/100
Reasoning: ${analyst.procurementReasoning}
Margin defense: ${analyst.marginDefense}
Discounted early: ${analyst.discountedEarly}

ENABLEMENT SCORE: ${analyst.enablementScore}/100
Reasoning: ${analyst.enablementReasoning}
Call control: ${analyst.callControl}
Used discovery: ${analyst.usedDiscovery}

SKILL DIMENSION SCORES:
${criteria.map(c => `- ${c.name}: ${analyst.dimensions[c.key]}/100`).join('\n')}

WEIGHTED FINAL SCORE (60% procurement, 40% enablement): ${weightedScore}/100

NUMBERED TRANSCRIPT (cite turns by their [N] index):
${numberedTranscript}

Grade scale: A=90+, B=75-89, C=60-74, D=45-59, F=below 45

Write a crisp executive summary. Each feedback field must be under 20 words. Be direct, not motivational. This is enterprise-grade feedback.

For whatYouDidRight, whatYouDidWrong, and oneThingToFixNext, also cite the specific transcript turn that best supports it: its exact [N] index, the exact quote from that turn copied verbatim (not paraphrased), a short explanation of the gap or strength it shows, and a betterResponse.

Rules for every betterResponse (this is the part reps act on, so be strict):
1. It is a script line, not advice. Write the exact words the rep would say aloud, in first person, 1-3 short spoken sentences, max 45 words. Wrong: "Ask about their budget process." Right: "Before I move on the price, what does your finance team need to see to approve a number like this?"
2. Before writing it, re-read the buyer's turn(s) just before the cited turn. Use at least one concrete detail the buyer actually said (a number, system, deadline, name, objection or constraint). Never invent facts, figures or product features that are not in the transcript.
3. Do not repeat a move the rep already made anywhere in the transcript, and do not ask something the buyer has already answered. If the rep already tried it and it failed, give a different move.
4. Avoid empty phrases such as "open-ended questions", "build rapport", "pain points", "value proposition", "active listening". Name the specific move instead (for example: a give-and-get trade, a question about who signs off, a reply that restates the buyer's own number).
5. On price, never offer a bare concession. Tie any movement to something the buyer gives in return (term length, volume, payment timing, a reference).
6. For whatYouDidRight, betterResponse shows how to push the same strong move one step further, in the same spoken style.
7. Cite three different turns where the transcript allows. The oneThingToFixNext line must be something the rep can do on the very next call, not a repeat of whatYouDidWrong.`,
  })

  return {
    grade: executiveResult.object.grade,
    verdict: executiveResult.object.verdict,
    whatYouDidRight: executiveResult.object.whatYouDidRight,
    whatYouDidRightEvidence: validateEvidence(executiveResult.object.whatYouDidRightEvidence, turns),
    whatYouDidWrong: executiveResult.object.whatYouDidWrong,
    whatYouDidWrongEvidence: validateEvidence(executiveResult.object.whatYouDidWrongEvidence, turns),
    oneThingToFixNext: executiveResult.object.oneThingToFixNext,
    oneThingToFixNextEvidence: validateEvidence(executiveResult.object.oneThingToFixNextEvidence, turns),
    analysts: {
      procurement: {
        score: analyst.procurementScore,
        reasoning: analyst.procurementReasoning,
        marginDefense: analyst.marginDefense,
        discountedEarly: analyst.discountedEarly,
      },
      enablement: {
        score: analyst.enablementScore,
        reasoning: analyst.enablementReasoning,
        callControl: analyst.callControl,
        usedDiscovery: analyst.usedDiscovery,
      }
    }
  }
}
