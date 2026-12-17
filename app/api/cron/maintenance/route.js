import { NextResponse } from 'next/server'
import { runTask as runKeepalive } from '@/app/api/cron/db-keepalive/route'
import { runTask as runPurge } from '@/app/api/cron/purge-conversations/route'
import { logger } from '@/lib/logger.mjs'

// Maintenance dispatcher — consolidates db-keepalive and purge-conversations
// into a single cron endpoint to fit Vercel Hobby's 2-cron limit.
//
// Runs daily at 2:30 AM UTC. Keepalive runs first (ensures Atlas M0 stays
// active), then the ElevenLabs + MongoDB retention purge.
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

  // 1. DB keep-alive — quick ping to prevent Atlas M0 pause
  try {
    results.keepalive = await runKeepalive()
  } catch (err) {
    logger.error('Maintenance keepalive crashed', { task: 'keepalive', error: err.message, stack: err.stack })
    results.keepalive = { ok: false, error: String(err) }
  }

  // 2. Retention purge — ElevenLabs conversations + MongoDB data retention
  try {
    results.purge = await runPurge()
  } catch (err) {
    logger.error('Maintenance purge crashed', { task: 'purge', error: err.message, stack: err.stack })
    results.purge = { error: String(err) }
  }

  const hasErrors = !results.keepalive?.ok || results.purge?.error
  return NextResponse.json(results, { status: hasErrors ? 207 : 200 })
}
