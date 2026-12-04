import { NextResponse } from 'next/server'
import { MongoClient } from 'mongodb'
import {
  validateIntegrationUrl, isPrivateOrLocalAddress, signBody,
  formatSlackReminder, formatTeamsReminder, buildReminderPayload,
} from '@/lib/webhooks.mjs'
import dns from 'node:dns/promises'

// Scheduled Practice Reminders (Phase 2, Item 5)
//
// Runs daily. Checks all open assignments across all workspaces for
// upcoming due dates and fires Slack/Teams/webhook nudges using the
// existing notification infrastructure (workspaceSettings.integrations).
//
// Reminder windows:
//   - 1 day before due date  (urgency: 'due_tomorrow')
//   - On the due date        (urgency: 'due_today')
//   - 1 day after due date   (urgency: 'overdue')
//
// Only fires one reminder per assignment per day — a `lastReminderSentAt`
// field on the assignment prevents duplicates across retries.
//
// Manual trigger:
//   curl -X GET "https://repready.site/api/cron/practice-reminders" \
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

/** Send a notification to one integration channel. */
async function sendReminder(kind, url, secret, payload) {
  const check = validateIntegrationUrl(kind, url)
  if (!check.ok) return { ok: false, error: 'invalid_url' }
  if (kind === 'webhook') {
    const host = new URL(check.url).hostname
    let addrs
    try {
      addrs = await dns.lookup(host, { all: true })
    } catch {
      return { ok: false, error: 'dns_failed' }
    }
    if (!addrs.length || addrs.some((a) => isPrivateOrLocalAddress(a.address))) {
      return { ok: false, error: 'blocked_address' }
    }
  }
  let body, headers = { 'Content-Type': 'application/json' }
  if (kind === 'slack') body = JSON.stringify(payload.slack)
  else if (kind === 'teams') body = JSON.stringify(payload.teams)
  else {
    body = JSON.stringify(payload.webhook)
    if (secret) headers['X-RepReady-Signature'] = signBody(secret, body)
    headers['X-RepReady-Event'] = 'practice.reminder'
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const res = await fetch(check.url, {
      method: 'POST', headers, body,
      signal: controller.signal, redirect: 'manual',
    })
    return { ok: res.status >= 200 && res.status < 300, status: res.status }
  } catch (e) {
    return { ok: false, error: e?.name === 'AbortError' ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
  }
}

/** Core logic — callable from the dispatcher or standalone. */
export async function runPracticeReminders() {
  try {
    const db = await getDb()
    const now = new Date()
    const todayStr = now.toISOString().slice(0, 10) // 'YYYY-MM-DD'

    // Compute the 3-day window we care about
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    const yesterdayStr = yesterday.toISOString().slice(0, 10)

    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const tomorrowStr = tomorrow.toISOString().slice(0, 10)

    // Find all assignments with due dates in [yesterday, tomorrow] that
    // haven't already been reminded today
    const assignments = await db.collection('assignments')
      .find({
        dueDate: { $in: [yesterdayStr, todayStr, tomorrowStr] },
        $or: [
          { lastReminderSentAt: { $exists: false } },
          { lastReminderSentAt: { $lt: todayStr } },
        ],
      })
      .limit(500)
      .toArray()

    if (!assignments.length) {
      return {
        ok: true,
        checked: 0,
        reminded: 0,
        message: 'No assignments need reminders today',
      }
    }

    // Group assignments by orgId so we can look up workspace integrations once
    const byOrg = {}
    for (const a of assignments) {
      if (!byOrg[a.orgId]) byOrg[a.orgId] = []
      byOrg[a.orgId].push(a)
    }

    const results = {
      assignmentsChecked: assignments.length,
      remindersAttempted: 0,
      remindersSent: 0,
      errors: [],
    }

    for (const [orgId, orgAssignments] of Object.entries(byOrg)) {
      // Find workspace settings for this org to get integrations
      // The workspaceId is the orgId for company-email workspaces
      const wsDoc = await db.collection('workspaceSettings').findOne({ _id: orgId })
      const integrations = wsDoc?.integrations
      if (!integrations) {
        // No integrations configured — skip but still mark reminded
        // so we don't recheck tomorrow
        const ids = orgAssignments.map((a) => a.id)
        await db.collection('assignments').updateMany(
          { id: { $in: ids } },
          { $set: { lastReminderSentAt: todayStr } }
        )
        continue
      }

      // Build reminders grouped by urgency
      const remindersByUrgency = { due_tomorrow: [], due_today: [], overdue: [] }

      for (const a of orgAssignments) {
        let urgency
        if (a.dueDate === tomorrowStr) urgency = 'due_tomorrow'
        else if (a.dueDate === todayStr) urgency = 'due_today'
        else if (a.dueDate === yesterdayStr) urgency = 'overdue'
        else continue

        const daysUntilDue = a.dueDate === tomorrowStr ? 1 : a.dueDate === todayStr ? 0 : -1

        // Create a reminder entry per assignee
        const assignees = a.assignees || []
        if (assignees.length === 0) {
          // If no specific assignees, still send a general reminder
          remindersByUrgency[urgency].push({
            title: a.title,
            persona: a.persona || 'general',
            dueDate: a.dueDate,
            daysUntilDue,
            assignee: 'all reps',
            assignmentId: a.id,
          })
        } else {
          for (const email of assignees) {
            remindersByUrgency[urgency].push({
              title: a.title,
              persona: a.persona || 'general',
              dueDate: a.dueDate,
              daysUntilDue,
              assignee: email,
              assignmentId: a.id,
            })
          }
        }
      }

      // Send one notification per urgency level (batched, not per-assignment)
      for (const [urgency, reminders] of Object.entries(remindersByUrgency)) {
        if (!reminders.length) continue
        results.remindersAttempted++

        const payload = {
          slack: formatSlackReminder(reminders, urgency),
          teams: formatTeamsReminder(reminders, urgency),
          webhook: buildReminderPayload(reminders, urgency),
        }

        const jobs = []
        if (integrations.slackUrl) jobs.push(sendReminder('slack', integrations.slackUrl, null, payload))
        if (integrations.teamsUrl) jobs.push(sendReminder('teams', integrations.teamsUrl, null, payload))
        if (integrations.webhookUrl) jobs.push(sendReminder('webhook', integrations.webhookUrl, integrations.webhookSecret, payload))

        const sent = await Promise.allSettled(jobs)
        const anyOk = sent.some((r) => r.status === 'fulfilled' && r.value.ok)
        if (anyOk) results.remindersSent++
        else {
          results.errors.push({ orgId, urgency, error: 'all_channels_failed' })
        }
      }

      // Mark all assignments in this org as reminded today
      const ids = orgAssignments.map((a) => a.id)
      await db.collection('assignments').updateMany(
        { id: { $in: ids } },
        { $set: { lastReminderSentAt: todayStr } }
      )
    }

    console.log(`[cron/practice-reminders] checked=${results.assignmentsChecked}, sent=${results.remindersSent}`)

    return { ok: true, ...results }
  } catch (error) {
    console.error('[cron/practice-reminders] Fatal error:', error)
    return { ok: false, error: 'practice-reminders failed', detail: String(error) }
  }
}

export async function GET(request) {
  const authHeader = request.headers.get('authorization')
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`
  if (!process.env.CRON_SECRET || authHeader !== expectedAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const result = await runPracticeReminders()
  return NextResponse.json(result, { status: result.ok ? 200 : 500 })
}
