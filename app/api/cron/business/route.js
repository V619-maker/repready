import { NextResponse } from 'next/server'
import { runTask as runSyncDeals } from '@/app/api/cron/sync-deal-outcomes/route'
import { runTask as runReminders } from '@/app/api/cron/practice-reminders/route'
import { logger } from '@/lib/logger.mjs'

// Business dispatcher — consolidates sync-deal-outcomes and practice-reminders
// into a single cron endpoint to fit Vercel Hobby's 2-cron limit.
//
// Runs daily at 7:00 AM UTC (12:30 PM IST). Deal outcomes sync first so
// that any freshly-closed deals are reflected before reminders go out.
//
// Individual endpoints still work for manual testing via curl.

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request) {
  const authHeader = request.headers.get('authorization')
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`
  if (!process.env.CRON_SECRET || authHeader !== expectedAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results = {}

  // 1. Sync CRM deal outcomes onto session documents
  try {
    results.syncDeals = await runSyncDeals()
  } catch (err) {
    logger.error('Business cron sync-deal-outcomes crashed', { task: 'sync-deal-outcomes', error: err.message, stack: err.stack })
    results.syncDeals = { error: String(err) }
  }

  // 2. Send practice assignment reminders via Slack/Teams/webhook
  try {
    results.reminders = await runReminders()
  } catch (err) {
    logger.error('Business cron practice-reminders crashed', { task: 'practice-reminders', error: err.message, stack: err.stack })
    results.reminders = { error: String(err) }
  }

  const hasErrors = results.syncDeals?.error || results.reminders?.error
  return NextResponse.json(results, { status: hasErrors ? 207 : 200 })
}
