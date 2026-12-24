import { NextResponse } from 'next/server'
import { getDb, dbQuery, dbMutate } from '@/lib/db.mjs'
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

// Database connection is now managed by lib/db.mjs

/** Core logic — importable by the dispatcher cron. */
export async function runTask() {
  try {
    const db = await getDb()

    // Find all workspaces that have a CRM connected
    // System-level cron: scan all workspaces with CRM — skipScopeCheck for system query
    const workspaces = await dbQuery('workspaceSettings', { 'crm.provider': { $exists: true, $ne: null } }, { skipScopeCheck: true, label: 'cron.syncDeals.workspaces' })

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
        // Match both new sessions (workspaceId stamped) and legacy sessions (orgId === workspaceId)
        const sessions = await dbQuery('sessions', {
            crmDealId: { $exists: true, $ne: null },
            $and: [
              { $or: [{ workspaceId }, { orgId: workspaceId }] },
              {
                $or: [
                  { dealOutcome: { $exists: false } },
                  { dealOutcome: 'open' },
                ],
              },
            ],
          }, { projection: { _id: 1, crmDealId: 1, userEmail: 1 }, limit: 200, skipScopeCheck: true, label: 'cron.syncDeals.sessions' })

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
            const updateResult = await dbMutate('sessions', 'updateMany',
              { _id: { $in: sessionIds } },
              {
                $set: {
                  dealOutcome: outcome,
                  dealAmount: amount,
                  dealClosedAt: closeDate,
                  dealStage: stage,
                  dealOutcomeSyncedAt: new Date().toISOString(),
                },
              },
              { skipScopeCheck: true, label: 'cron.syncDeals.updateOutcome' }
            )
            results.outcomesWritten += updateResult.modifiedCount
          }
        }
      } catch (wsErr) {
        results.errors.push({ workspaceId, error: wsErr?.message || String(wsErr) })
      }
    }

    console.log(`[cron/sync-deal-outcomes] checked=${results.workspacesChecked} workspaces, ${results.sessionsChecked} sessions, wrote=${results.outcomesWritten} outcomes`)

    return results
  } catch (error) {
    console.error('[cron/sync-deal-outcomes] Fatal error:', error)
    return { error: 'sync-deal-outcomes failed', detail: String(error) }
  }
}

export async function GET(request) {
  const authHeader = request.headers.get('authorization')
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`
  if (!process.env.CRON_SECRET || authHeader !== expectedAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const result = await runTask()
  const status = result.error ? 500 : 200
  return NextResponse.json(result, { status })
}
