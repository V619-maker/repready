// Google Calendar integration — OAuth helpers and upcoming-events fetcher.
// Pure functions + thin API wrappers. No DB access — the route handler owns that.
//
// OAuth flow:
//   1. GET /api/calendar/auth-url → redirects to Google consent
//   2. Google redirects back with ?code= → POST /api/calendar/connect stores tokens
//   3. GET /api/calendar/upcoming fetches next 7 days of meetings
//   4. POST /api/calendar/disconnect removes tokens

const GOOGLE_AUTH_BASE = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3'

// Scopes: read-only calendar events (we never write to their calendar)
const SCOPES = 'https://www.googleapis.com/auth/calendar.events.readonly'

// ── Config ──────────────────────────────────────────────────────────────
// All three env vars are required for the OAuth flow. The redirect URI
// must be registered in Google Cloud Console.

export function getCalendarConfig() {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID || ''
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET || ''
  const redirectUri = process.env.GOOGLE_CALENDAR_REDIRECT_URI || ''
  const configured = !!(clientId && clientSecret && redirectUri)
  return { clientId, clientSecret, redirectUri, configured }
}

// ── OAuth ───────────────────────────────────────────────────────────────

/** Build the Google OAuth consent URL. `state` should be a signed token. */
export function buildAuthUrl(clientId, redirectUri, state) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',   // get a refresh_token
    prompt: 'consent',        // force refresh_token every time
    state,
  })
  return `${GOOGLE_AUTH_BASE}?${params}`
}

/** Exchange authorization code for access + refresh tokens. */
export async function exchangeCode(fetchImpl, clientId, clientSecret, redirectUri, code) {
  const r = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    return { ok: false, error: `Token exchange failed (${r.status}): ${text.slice(0, 200)}` }
  }
  const data = await r.json()
  if (!data.access_token) return { ok: false, error: 'No access_token in response' }
  return {
    ok: true,
    tokens: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || null,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    },
  }
}

/** Refresh an expired access token using the refresh token. */
export async function refreshAccessToken(fetchImpl, clientId, clientSecret, refreshToken) {
  const r = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    return { ok: false, error: `Token refresh failed (${r.status}): ${text.slice(0, 200)}` }
  }
  const data = await r.json()
  if (!data.access_token) return { ok: false, error: 'No access_token in refresh response' }
  return {
    ok: true,
    tokens: {
      accessToken: data.access_token,
      refreshToken: refreshToken,          // Google doesn't always re-issue refresh tokens
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    },
  }
}

/** Returns a valid access token, refreshing if expired. */
export async function getValidToken(fetchImpl, config, storedTokens) {
  if (!storedTokens?.accessToken) return { ok: false, error: 'No stored tokens' }
  // 60s buffer before expiry
  if (storedTokens.expiresAt && storedTokens.expiresAt > Date.now() + 60_000) {
    return { ok: true, accessToken: storedTokens.accessToken, refreshed: false }
  }
  if (!storedTokens.refreshToken) return { ok: false, error: 'Token expired and no refresh token' }
  const result = await refreshAccessToken(fetchImpl, config.clientId, config.clientSecret, storedTokens.refreshToken)
  if (!result.ok) return result
  return { ok: true, accessToken: result.tokens.accessToken, refreshed: true, newTokens: result.tokens }
}

// ── Calendar API ────────────────────────────────────────────────────────

/**
 * Fetch upcoming calendar events for the next `days` days.
 * Returns only events with at least one attendee (actual meetings, not blocks).
 * Max 50 events.
 */
export async function fetchUpcomingEvents(fetchImpl, accessToken, { days = 7, maxResults = 50 } = {}) {
  const now = new Date()
  const end = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
  const params = new URLSearchParams({
    timeMin: now.toISOString(),
    timeMax: end.toISOString(),
    maxResults: String(maxResults),
    singleEvents: 'true',    // expand recurring events
    orderBy: 'startTime',
  })
  const r = await fetchImpl(`${GOOGLE_CALENDAR_API}/calendars/primary/events?${params}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    return { ok: false, error: `Calendar API error (${r.status}): ${text.slice(0, 200)}` }
  }
  const data = await r.json()
  const events = (data.items || [])
    .filter(e => e.status !== 'cancelled')
    .map(e => ({
      id: e.id,
      summary: e.summary || '(no title)',
      description: (e.description || '').slice(0, 500),
      start: e.start?.dateTime || e.start?.date || null,
      end: e.end?.dateTime || e.end?.date || null,
      location: e.location || null,
      attendees: (e.attendees || [])
        .filter(a => !a.self && !a.resource)
        .map(a => ({
          email: a.email,
          name: a.displayName || null,
          responseStatus: a.responseStatus || null,
        })),
      htmlLink: e.htmlLink || null,
      organizer: e.organizer ? { email: e.organizer.email, name: e.organizer.displayName || null } : null,
    }))
  return { ok: true, events }
}

// ── Deal matching ───────────────────────────────────────────────────────

/**
 * Match calendar events to CRM deals by attendee email.
 * `deals` should be an array of { id, name, amount, stage, contactEmail, contacts }.
 * Returns events enriched with `matchedDeal: { id, name, amount, stage } | null`.
 */
export function matchEventsToDeal(events, deals) {
  if (!deals || deals.length === 0) return events.map(e => ({ ...e, matchedDeal: null }))

  // Build a lookup: contactEmail -> deal
  const emailToDeal = new Map()
  for (const deal of deals) {
    // Some CRM adapters return a single contactEmail, others return contacts array
    const emails = []
    if (deal.contactEmail) emails.push(deal.contactEmail.toLowerCase())
    if (Array.isArray(deal.contacts)) {
      for (const c of deal.contacts) {
        if (c.email) emails.push(c.email.toLowerCase())
      }
    }
    for (const email of emails) {
      if (!emailToDeal.has(email)) {
        emailToDeal.set(email, { id: deal.id, name: deal.name, amount: deal.amount, stage: deal.stage })
      }
    }
  }

  return events.map(event => {
    let matchedDeal = null
    for (const attendee of event.attendees) {
      const deal = emailToDeal.get(attendee.email.toLowerCase())
      if (deal) {
        matchedDeal = deal
        break
      }
    }
    return { ...event, matchedDeal }
  })
}

/**
 * Build a prep link URL for a given event and optional deal.
 * The link opens /deck with query params that the deck page reads to auto-load context.
 */
export function buildPrepLink(baseUrl, event, dealId) {
  const params = new URLSearchParams()
  params.set('prep', event.id)
  params.set('meeting', event.summary)
  if (event.start) params.set('meetingTime', event.start)
  if (dealId) params.set('deal', dealId)
  return `${baseUrl}/deck?${params}`
}

// ── State signing ───────────────────────────────────────────────────────
// HMAC-SHA256 to sign OAuth state params (prevents CSRF).

import { createHmac } from 'crypto'

export function signState(secret, payload) {
  const data = JSON.stringify(payload)
  const sig = createHmac('sha256', secret).update(data).digest('hex')
  return Buffer.from(JSON.stringify({ d: data, s: sig })).toString('base64url')
}

export function verifyState(secret, encoded) {
  try {
    const { d, s } = JSON.parse(Buffer.from(encoded, 'base64url').toString())
    const expected = createHmac('sha256', secret).update(d).digest('hex')
    if (s !== expected) return null
    return JSON.parse(d)
  } catch {
    return null
  }
}
