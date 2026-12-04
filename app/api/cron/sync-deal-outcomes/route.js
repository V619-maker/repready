import { NextResponse } from 'next/server'
import { MongoClient } from 'mongodb'
import { getCrmAdapter, openCrmSession } from '@/lib/crm.mjs'

// CRM Deal-Outcome Feedback Loop (Phase 2, Item 4)
//
// Runs daily. For every workspace with a CRM connected, finds sessions
// tagged with a crmDealId whose outcome hasn't been resolved yet, fetches
// the deal's current stage from the CRM, and writes `dealOutcome`,
// `dealAmount` and `dealClosedAt` back onto the session document.
//
// The existing correlation engine (GET /api/analytics/revenue) already
// fetches outcomes live, but that happens per-request and is capped at 50
// deals. This cron writes outcomes *onto* the sessions so the correlation
// engine — and any future analytics — can read them without calling the
// CRM at all, and without the 50-deal cap.
//
// Manual trigger:
//   curl -X GET "https://repready.site/api/cron/sync-deal-outcomes" \
//        -H "Authorization: Bearer YOUR_CRON_SECRET"

export const dynamic = 'force-dynamic'
export const maxDuration = 60

let cachedClient = null
async function getDb() {
  if (!cachedClient) {
    const client = new MongoClient(process.env.MONGO_URL)
    await client.connect()
    cachedClient = client
  }
  return cachedClient.db(process.env.DB_NAME || 'repready')
}

/** Core logic — callable from the dispatcher or standalone. */
export async function runSyncDealOutcomes() {
  try {
    const db = await getDb()

    // Find all workspaces that have a CRM connected
    const workspaces = await db.collection('workspaceSettings')
      .find({ 'crm.provider': { $exists: true, $ne: null } })
      .toArray()

    const results = {
      workspacesChecked: 0,
      sessionsChecked: 0,
      outcomesWritten: 0,
      errors: [],
    }

    for (const ws of workspaces) {
      const workspaceId = ws._id
      const adapter = getCrmAdapter(ws.crm?.provider)
      if (!adapter || !ws.crm?.creds) continue

      results.workspacesChecked++

      try {
        // Find sessions tagged with a CRM deal that don't yet have a resolved
        // outcome (dealOutcome is absent or 'open'). We process up to 200 per
        // workspace per run to stay within Vercel's 10-second hobby timeout.
        const sessions = await db.collection('sessions')
          .find({
            workspaceId,
            crmDealId: { $exists: true, $ne: null },
            $or: [
              { dealOutcome: { $exists: false } },
              { dealOutcome: 'open' },
            ],
          })
          .project({ _id: 1, crmDealId: 1, userEmail: 1 })
          .limit(200)
          .toArray()

        if (!sessions.length) continue
        results.sessionsChecked += sessions.length

        // Group sessions by dealId to minimise CRM API calls
        const dealIdToSessions = {}
        for (const s of sessions) {
          if (!dealIdToSessions[s.crmDealId]) {
            dealIdToSessions[s.crmDealId] = { sessions: [], email: s.userEmail }
          }
          dealIdToSessions[s.crmDealId].sessions.push(s._id)
        }

        // Open one CRM session per workspace (uses cached session under the hood)
        const sampleEmail = sessions[0].userEmail
        const crmSess = await openCrmSession(adapter, fetch, ws.crm.creds, workspaceId, sampleEmail)
        if (!crmSess.ok) {
          results.errors.push({ workspaceId, error: 'crm_auth_failed' })
          continue
        }

        const labels = await adapter.stageLabels(fetch, crmSess.ctx)
        const dealIds = Object.keys(dealIdToSessions)

        // Fetch deals in parallel, capped at 50 concurrent to avoid CRM rate-limits
        const BATCH = 50
        for (let i = 0; i < dealIds.length; i += BATCH) {
          const batch = dealIds.slice(i, i + BATCH)
          const outcomes = await Promise.allSettled(
            batch.map(async (dealId) => {
              const got = await adapter.getDeal(fetch, crmSess.ctx, dealId)
              if (!got.ok || !got.deal) return null
              const stageName = labels[got.deal.stage] || got.deal.stage || ''
              const isWon = /closed[\s-]*won|won/i.test(stageName)
              const isLost = /closed[\s-]*lost|lost/i.test(stageName)
              return {
                dealId,
                outcome: isWon ? 'won' : isLost ? 'lost' : 'open',
                amount: got.deal.amount || 0,
                closeDate: got.deal.closeDate || null,
                stage: stageName,
              }
            })
          )

          // Write outcomes back to session documents
          for (const r of outcomes) {
            if (r.status !== 'fulfilled' || !r.value) continue
            const { dealId, outcome, amount, closeDate, stage } = r.value

            // Only write if the deal is now won or lost (skip still-open deals —
            // they'll be re-checked on the next run)
            if (outcome === 'open') continue

            const sessionIds = dealIdToSessions[dealId].sessions
            const updateResult = await db.collection('sessions').updateMany(
              { _id: { $in: sessionIds } },
              {
                $set: {
                  dealOutcome: outcome,
                  dealAmount: amount,
                  dealClosedAt: closeDate,
                  dealStage: stage,
                  dealOutcomeSyncedAt: new Date().toISOString(),
                },
              }
            )
            results.outcomesWritten += updateResult.modifiedCount
          }
        }
      } catch (wsErr) {
        results.errors.push({ workspaceId, error: wsErr?.message || String(wsErr) })
      }
    }

    console.log(`[cron/sync-deal-outcomes] checked=${results.workspacesChecked} workspaces, ${results.sessionsChecked} sessions, wrote=${results.outcomesWritten} outcomes`)

    return { ok: true, ...results }
  } catch (error) {
    console.error('[cron/sync-deal-outcomes] Fatal error:', error)
    return { ok: false, error: 'sync-deal-outcomes failed', detail: String(error) }
  }
}

export async function GET(request) {
  const authHeader = request.headers.get('authorization')
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`
  if (!process.env.CRON_SECRET || authHeader !== expectedAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const result = await runSyncDealOutcomes()
  return NextResponse.json(result, { status: result.ok ? 200 : 500 })
}
