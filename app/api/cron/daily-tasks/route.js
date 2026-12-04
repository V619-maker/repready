import { NextResponse } from 'next/server'
import { runSyncDealOutcomes } from '../sync-deal-outcomes/route'
import { runPracticeReminders } from '../practice-reminders/route'

// Consolidated daily business-logic cron — runs sync-deal-outcomes +
// practice-reminders.
//
// Vercel Hobby allows only 2 cron jobs. This dispatcher merges the two
// business-logic tasks into a single invocation. sync-deal-outcomes
// runs first (CRM data sync), then practice-reminders (notifications).
//
// Each sub-task runs sequentially and independently — a failure in one
// does not prevent the other from running.
//
// The original individual routes remain functional for manual testing:
//   curl -X GET "https://repready.site/api/cron/sync-deal-outcomes" \
//        -H "Authorization: Bearer YOUR_CRON_SECRET"
//   curl -X GET "https://repready.site/api/cron/practice-reminders" \
//        -H "Authorization: Bearer YOUR_CRON_SECRET"

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(request) {
  const authHeader = request.headers.get('authorization')
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`
  if (!process.env.CRON_SECRET || authHeader !== expectedAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results = {}

  // 1. Sync CRM deal outcomes onto session documents
  try {
    results.syncDealOutcomes = await runSyncDealOutcomes()
  } catch (error) {
    console.error('[cron/daily-tasks] sync-deal-outcomes threw:', error)
    results.syncDealOutcomes = { ok: false, error: String(error) }
  }

  // 2. Send practice assignment reminders
  try {
    results.practiceReminders = await runPracticeReminders()
  } catch (error) {
    console.error('[cron/daily-tasks] practice-reminders threw:', error)
    results.practiceReminders = { ok: false, error: String(error) }
  }

  const allOk = results.syncDealOutcomes?.ok && results.practiceReminders?.ok
  console.log(`[cron/daily-tasks] syncDeals=${results.syncDealOutcomes?.ok}, reminders=${results.practiceReminders?.ok}`)

  return NextResponse.json(results, { status: allOk ? 200 : 207 })
}
