import { NextResponse } from 'next/server'
import { runDbKeepalive } from '../db-keepalive/route'
import { runPurgeConversations } from '../purge-conversations/route'

// Consolidated maintenance cron — runs db-keepalive + purge-conversations.
//
// Vercel Hobby allows only 2 cron jobs. This dispatcher merges the two
// maintenance tasks (db-keepalive at 2:30 AM UTC and purge-conversations
// at 3:00 AM UTC) into a single invocation so the other slot can be used
// for business-logic tasks.
//
// Each sub-task runs sequentially — db-keepalive first (fast, confirms
// the database is reachable) then purge-conversations. If db-keepalive
// fails, purge is still attempted (it uses its own connection/API).
//
// The original individual routes remain functional for manual testing:
//   curl -X GET "https://repready.site/api/cron/db-keepalive" \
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

  // 1. DB keep-alive (fast — usually < 1s)
  try {
    results.dbKeepalive = await runDbKeepalive()
  } catch (error) {
    console.error('[cron/maintenance] db-keepalive threw:', error)
    results.dbKeepalive = { ok: false, error: String(error) }
  }

  // 2. Purge old ElevenLabs conversations
  try {
    results.purgeConversations = await runPurgeConversations()
  } catch (error) {
    console.error('[cron/maintenance] purge-conversations threw:', error)
    results.purgeConversations = { ok: false, error: String(error) }
  }

  const allOk = results.dbKeepalive?.ok && results.purgeConversations?.ok
  console.log(`[cron/maintenance] dbKeepalive=${results.dbKeepalive?.ok}, purge=${results.purgeConversations?.ok}`)

  return NextResponse.json(results, { status: allOk ? 200 : 207 })
}
