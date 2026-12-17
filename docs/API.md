# RepReady API Reference

> Internal documentation for the RepReady REST API.
> Base URL: `https://repready.site/api`
> All endpoints are served from a single Next.js App Router application.

---

## Table of Contents

1. [Authentication](#authentication)
2. [Rate Limiting](#rate-limiting)
3. [Error Handling](#error-handling)
4. [CORS](#cors)
5. [Endpoints](#endpoints)
   - [Health & Diagnostics](#health--diagnostics)
   - [Core Simulation](#core-simulation)
   - [User Management](#user-management)
   - [Sessions](#sessions)
   - [Data Protection (DPDP)](#data-protection-dpdp)
   - [Product Docs](#product-docs)
   - [Scenarios](#scenarios)
   - [Real Calls](#real-calls)
   - [Persona Access](#persona-access)
   - [Boardroom](#boardroom)
   - [Analytics](#analytics)
   - [Admin — Reps](#admin--reps)
   - [Admin — Criteria](#admin--criteria)
   - [Admin — Score Consistency](#admin--score-consistency)
   - [Admin — Integrations (Webhooks)](#admin--integrations-webhooks)
   - [Admin — Export Sessions](#admin--export-sessions)
   - [Admin — CRM](#admin--crm)
   - [CRM (Rep-facing)](#crm-rep-facing)
   - [Admin — Calendar](#admin--calendar)
   - [Calendar (Rep-facing)](#calendar-rep-facing)
   - [Admin — Gong](#admin--gong)
   - [Gong (Rep-facing)](#gong-rep-facing)
   - [Assignments](#assignments)
   - [Admin — Assignment Rules](#admin--assignment-rules)
   - [Admin — LMS](#admin--lms)
   - [Admin — Audit Logs](#admin--audit-logs)
   - [Admin — Org Settings](#admin--org-settings)
   - [Admin — SSO Config](#admin--sso-config)
   - [Rep Memory](#rep-memory)
   - [Benchmark](#benchmark)
   - [Migrations](#migrations)
   - [Standalone Endpoints](#standalone-endpoints)
6. [Cron Jobs](#cron-jobs)

---

## Authentication

All authenticated endpoints use **Clerk**. Two auth patterns are used:

| Pattern | Function | Returns |
|---------|----------|---------|
| `getAuthedEmail()` | Extracts email from Clerk session cookie | Email string or `null` |
| `auth()` | Clerk's native auth helper | `{ userId }` object |

Most endpoints in the catch-all route use `getAuthedEmail()`. The standalone `/api/deduct-credit` endpoint uses `auth()` for `userId`-based billing.

Unauthenticated requests return:
```json
{ "error": "Unauthorized" }   // 401
```

Admin endpoints additionally verify the user holds a **manager** role in the org:
```json
{ "error": "Forbidden" }   // 403
```

---

## Rate Limiting

All endpoints are protected by a **MongoDB-backed sliding-window rate limiter** (`lib/rateLimit.mjs`). Rate limit state is stored in the `rateLimits` collection with a TTL index.

**Two-tier approach:**
1. **Global safety net** — applied to every request (except `/root` and `/`), before endpoint-specific limits.
2. **Endpoint-specific limits** — tighter limits for expensive operations.

### Rate Limit Categories

| Category | Limit | Window | Description |
|----------|-------|--------|-------------|
| `global` | 120 req | 60s | Per authenticated user (all endpoints) |
| `globalUnauthed` | 30 req | 60s | Per IP for unauthenticated requests |
| `evaluate` | 10 req | 60s | Gemini scoring (negotiate, scorecard) |
| `upload` | 10 req | 60s | File uploads |
| `productDoc` | 20 req | 60s | Product doc CRUD |
| `read` | 60 req | 60s | General data reads |
| `auth` | 10 req | 60s | Brute force prevention |
| `coach` | 10 req | 60s | Coaching debrief (Gemini) |
| `boardroom` | 10 req | 60s | Boardroom scoring (Gemini) |
| `adminWrite` | 20 req | 60s | Manager write operations |
| `adminRead` | 30 req | 60s | Manager read operations |
| `deductCredit` | 5 req | 60s | Credit deduction (billing) |

### Rate Limit Response

When rate-limited, returns **429 Too Many Requests**:
```json
{
  "error": "Too many requests",
  "retryAfterSeconds": 42
}
```
Headers include `Retry-After`.

---

## Error Handling

Centralized error handling via `lib/api-error.mjs`.

### Error Response Shape

```json
{
  "error": "Human-readable message",
  "code": "MACHINE_READABLE_CODE"
}
```

### Error Codes

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `VALIDATION_FAILED` | 400 | Input validation failed |
| `MISSING_PARAM` | 400 | Required parameter missing |
| `INVALID_BODY` | 400 | Request body malformed |
| `UNAUTHORIZED` | 401 | Not authenticated |
| `FORBIDDEN` | 403 | Insufficient permissions |
| `NOT_FOUND` | 404 | Resource not found |
| `CONFLICT` | 409 | Conflicting state |
| `RATE_LIMITED` | 429 | Rate limit exceeded |
| `INTERNAL_ERROR` | 500 | Unexpected server error |
| `DB_ERROR` | 500 | Database operation failed |
| `EXTERNAL_SERVICE_ERROR` | 502 | Gemini/ElevenLabs/CRM call failed |
| `TIMEOUT` | 504 | Operation timed out |

---

## CORS

Origin-based CORS is enforced. Allowed origins are configured via `CORS_ORIGINS` env var (defaults to `https://repready.site`). Preflight `OPTIONS` requests are handled automatically.

---

## Endpoints

All paths below are relative to `/api`. The catch-all route (`app/api/[[...path]]/route.js`) handles most endpoints; standalone route files are noted.

---

### Health & Diagnostics

#### `GET /` or `GET /root`
Health check endpoint.

- **Auth:** None
- **Rate limit:** Exempt from global rate limit
- **Response:** `200 OK`
  ```json
  { "message": "RepReady API" }
  ```

#### `GET /test`
Diagnostic endpoint. Returns environment status and connectivity checks.

- **Auth:** None (safe — no billed calls, no data exposure)
- **Rate limit:** Global only
- **Response:** `200 OK` — environment diagnostics

---

### Core Simulation

#### `POST /negotiate`
Run a sales negotiation simulation round. Sends conversation history to Gemini and returns the AI buyer's response.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Request body:**
  ```json
  {
    "messages": [{ "role": "user|assistant", "content": "..." }],
    "persona": "...",
    "productContext": "...",
    "scenarioContext": "..."
  }
  ```
- **Response:** `200 OK` — AI buyer reply with conversation metadata

#### `POST /scorecard`
Evaluate a completed negotiation session. Sends the full transcript to Gemini for structured scoring.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Request body:**
  ```json
  {
    "messages": [{ "role": "...", "content": "..." }],
    "persona": "...",
    "productContext": "..."
  }
  ```
- **Response:** `200 OK` — Structured scorecard with dimension scores

#### `GET /personas`
List available buyer personas for simulations.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK`
  ```json
  [{ "name": "...", "description": "...", "difficulty": "..." }]
  ```

---

### User Management

#### `POST /register`
Register a new user after Clerk sign-up. Creates the user record and org association in MongoDB.

- **Auth:** Required (Clerk)
- **Rate limit:** `auth` (10/min)
- **Request body:**
  ```json
  { "email": "...", "name": "..." }
  ```
- **Response:** `200 OK` — User record

#### `GET /user`
Get the current user's profile, org membership, and feature entitlements.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — User profile with org and plan details

#### `POST /user/session`
Record a user session event (login tracking, session heartbeat).

- **Auth:** Required (Clerk)
- **Rate limit:** `auth` (10/min)
- **Response:** `200 OK`

#### `POST /request-access`
Request access to the platform (waitlist / approval flow).

- **Auth:** Required (Clerk)
- **Rate limit:** `auth` (10/min)
- **Request body:**
  ```json
  { "email": "...", "reason": "..." }
  ```
- **Response:** `200 OK`

---

### Sessions

#### `POST /sessions`
Create a new practice session record.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Request body:** Session configuration (persona, scenario, product context)
- **Response:** `200 OK` — Created session with ID

#### `GET /sessions`
List the current user's practice sessions.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Query params:** Pagination, date filters
- **Response:** `200 OK` — Array of session summaries

#### `DELETE /sessions`
Delete a specific session.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Query params:** `id` — Session ID
- **Response:** `200 OK`

---

### Data Protection (DPDP)

DPDP Act compliance endpoints for data portability and erasure.

#### `GET /my-data`
Export all personal data as a downloadable JSON archive.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Complete user data export

#### `DELETE /my-data`
Erase all personal data (right to erasure). Irreversible.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Response:** `200 OK` — Confirmation of data deletion

---

### Product Docs

#### `GET /product-docs`
List uploaded product documents for the user's org.

- **Auth:** Required (Clerk)
- **Rate limit:** `productDoc` (20/min)
- **Response:** `200 OK` — Array of product docs

#### `POST /product-docs`
Create a product document (paste text).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `productDoc` (20/min)
- **Request body:**
  ```json
  { "title": "...", "content": "..." }
  ```
- **Response:** `200 OK` — Created document

#### `DELETE /product-docs`
Delete a product document.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `productDoc` (20/min)
- **Query params:** `id`
- **Response:** `200 OK`

#### `POST /product-docs/upload`
Upload a product document file (txt, md, csv, pdf, docx).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `upload` (10/min)
- **Request body:** `multipart/form-data` with file
- **Supported types:** `.txt`, `.md`, `.csv`, `.pdf`, `.docx` (text types parsed directly; PDF/docx extracted)
- **Response:** `200 OK` — Uploaded document record

#### `POST /product-docs/settings`
Update product doc display/usage settings.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `GET /product-context`
Get the assembled product context string used in simulations (compiled from all active product docs).

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Merged product context text

---

### Scenarios

#### `GET /scenarios`
List custom scenarios for the user's org.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Array of scenarios

#### `GET /scenarios/brief`
Get a brief summary of available scenarios (lighter payload for dropdowns).

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK`

#### `POST /scenarios`
Create a custom scenario.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `DELETE /scenarios`
Delete a custom scenario.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Real Calls

#### `POST /real-calls`
Upload a real call recording for analysis.

- **Auth:** Required (Clerk)
- **Rate limit:** `upload` (10/min)
- **Request body:** `multipart/form-data` with audio file
- **Response:** `200 OK` — Upload confirmation with processing status

#### `GET /real-calls`
List real call recordings and their analysis results.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Array of call records

#### `POST /real-calls/confirm-speaker`
Confirm or correct speaker identification in a transcribed call.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Request body:**
  ```json
  { "callId": "...", "speakerMap": { "0": "rep", "1": "customer" } }
  ```
- **Response:** `200 OK`

---

### Persona Access

#### `GET /persona-access`
Get the persona access configuration for the user's org.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK`

#### `POST /persona-access`
Update persona access settings (which reps can access which personas).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Boardroom

#### `POST /boardroom`
Run a boardroom-style multi-evaluator scoring session. Sends transcript to Gemini with panel-of-judges prompt.

- **Auth:** Required (Clerk)
- **Rate limit:** `boardroom` (10/min)
- **Request body:** Session transcript and evaluation config
- **Response:** `200 OK` — Multi-dimensional scores with judge commentary

---

### Analytics

#### `GET /analytics`
Main analytics dashboard data — aggregated stats across sessions.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Query params:** Date range, rep filters
- **Response:** `200 OK` — Dashboard metrics

#### `GET /analytics/revenue`
Revenue impact analytics — correlating practice scores with deal outcomes.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `GET /analytics/coaching`
Coaching analytics — skill gaps, improvement trends, recommended focus areas.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `GET /analytics/benchmarks`
Benchmarking data — team and individual performance against baselines.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `GET /analytics/correlation`
Correlation analysis — statistical relationships between practice metrics and outcomes.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

---

### Admin — Reps

#### `GET /admin/reps`
List reps in the manager's org.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK` — Array of rep profiles with stats

#### `POST /admin/reps`
Add or update a rep in the org.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Admin — Criteria

#### `GET /criteria`
Get evaluation criteria (accessible to reps — their own org's criteria).

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK`

#### `GET /admin/criteria`
Get evaluation criteria (admin view with edit metadata).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/criteria`
Create or update evaluation criteria.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `DELETE /admin/criteria`
Delete an evaluation criterion.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Admin — Score Consistency

#### `GET /admin/score-consistency`
Analyze scoring consistency across evaluations — detects variance, bias, and calibration issues.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK` — Consistency metrics and flags

---

### Admin — Integrations (Webhooks)

#### `GET /admin/integrations`
List configured webhook integrations.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/integrations`
Create or update a webhook integration (Slack, Teams, generic webhook).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `POST /admin/integrations/test`
Send a test payload to a configured webhook.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `GET /admin/integrations/events`
List recent webhook delivery events.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/integrations/events/retry`
Retry a failed webhook delivery.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Admin — Export Sessions

#### `GET /admin/export-sessions`
Export practice sessions as CSV or JSON for the org.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Query params:** Date range, format (`csv` | `json`), rep filter
- **Response:** `200 OK` — File download

---

### Admin — CRM

#### `GET /admin/crm`
Get CRM integration status and configuration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/crm`
Connect or update CRM integration (HubSpot, Salesforce, Zoho).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `DELETE /admin/crm`
Disconnect CRM integration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `POST /admin/crm/settings`
Update CRM sync settings (field mappings, sync frequency).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### CRM (Rep-facing)

#### `GET /crm/deals`
List CRM deals accessible to the current rep.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Array of deal summaries

#### `GET /crm/deal-context`
Get deal context for use in simulations (pulled from CRM data).

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Query params:** `dealId`
- **Response:** `200 OK` — Deal context string

#### `POST /crm/log-practice`
Log a completed practice session back to the CRM as an activity.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Request body:**
  ```json
  { "dealId": "...", "sessionId": "...", "score": 85 }
  ```
- **Response:** `200 OK`

---

### Admin — Calendar

#### `POST /admin/calendar/connect`
Connect a calendar integration (Google Calendar).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `POST /admin/calendar/disconnect`
Disconnect calendar integration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `GET /admin/calendar/status`
Get calendar connection status.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

---

### Calendar (Rep-facing)

#### `GET /calendar/auth-url`
Get the OAuth authorization URL for calendar connection.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — `{ "url": "https://..." }`

#### `GET /calendar/upcoming`
List upcoming meetings from connected calendar.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Array of upcoming meetings

---

### Admin — Gong

#### `GET /admin/gong`
Get Gong integration status.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/gong`
Connect Gong integration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `DELETE /admin/gong`
Disconnect Gong integration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `POST /admin/gong/settings`
Update Gong sync settings.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Gong (Rep-facing)

#### `GET /gong/calls`
List Gong call recordings available for the current rep.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Array of call records

#### `POST /gong/import`
Import a Gong call for analysis within RepReady.

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Response:** `200 OK`

---

### Assignments

#### `GET /assignments/mine`
Get the current rep's assigned scenarios/practice tasks.

- **Auth:** Required (Clerk)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK` — Array of assignments

#### `GET /admin/assignments`
List all assignments for the org (manager view).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/assignments`
Create a new assignment for reps.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `DELETE /admin/assignments`
Delete an assignment.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Admin — Assignment Rules

#### `GET /admin/assignment-rules`
List auto-assignment rules.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/assignment-rules`
Create or update an auto-assignment rule.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `PUT /admin/assignment-rules`
Update an existing assignment rule.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `DELETE /admin/assignment-rules`
Delete an assignment rule.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

#### `POST /admin/assignment-rules/evaluate`
Dry-run an assignment rule to preview what it would match.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK` — Preview of matched reps/scenarios

---

### Admin — LMS

#### `GET /admin/lms/scorm-package`
Download a SCORM package for the org's practice content.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK` — SCORM package download

#### `GET /admin/lms/xapi-statements`
List xAPI statements for LMS reporting.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK` — Array of xAPI statements

#### `GET /admin/lms/config`
Get LMS integration configuration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/lms/config`
Update LMS integration configuration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Admin — Audit Logs

#### `GET /admin/audit-logs`
Query the audit log for the org.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Query params:** Date range, action type, actor filter
- **Response:** `200 OK` — Array of audit log entries

---

### Admin — Org Settings

#### `GET /admin/org-settings`
Get org-level settings (data retention, feature flags, branding).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/org-settings`
Update org-level settings.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Admin — SSO Config

#### `GET /admin/sso-config`
Get SSO/SAML configuration for the org.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK`

#### `POST /admin/sso-config`
Update SSO/SAML configuration.

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminWrite` (20/min)
- **Response:** `200 OK`

---

### Rep Memory

#### `POST /rep-memory`
Save or update the rep's performance memory (AI-generated coaching notes).

- **Auth:** Required (Clerk)
- **Rate limit:** `evaluate` (10/min)
- **Response:** `200 OK`

---

### Benchmark

#### `GET /benchmark`
Get benchmark data — industry/team-level comparison metrics.

- **Auth:** Required (Clerk)
- **Rate limit:** `read` (60/min)
- **Response:** `200 OK` — Benchmark comparisons

---

### Migrations

#### `GET /migrations`
List available and applied database migrations (admin diagnostic).

- **Auth:** Required (Clerk, Manager)
- **Rate limit:** `adminRead` (30/min)
- **Response:** `200 OK` — Migration status

---

### Standalone Endpoints

These endpoints are defined in their own route files, separate from the catch-all.

#### `POST /coach`
**File:** `app/api/coach/route.js`

Coaching debrief — sends a completed session transcript to Gemini for a coaching-style summary with actionable feedback.

- **Auth:** Required (Clerk via `getAuthedEmail()`)
- **Rate limit:** `coach` (10/min)
- **Model:** Gemini 2.5 Flash
- **Input sanitization:** `sanitizePromptInput()` applied to user content
- **Request body:** Session transcript and coaching config
- **Response:** `200 OK` — Coaching feedback

#### `POST /deduct-credit`
**File:** `app/api/deduct-credit/route.js`

Deduct a usage credit from the user's account after a billed action (simulation, scoring).

- **Auth:** Required (Clerk via `auth()` — uses `userId`)
- **Rate limit:** `deductCredit` (5/min)
- **Concurrency:** Uses `acquireCreditLock()` / `releaseCreditLock()` to prevent double-deduction
- **Request body:**
  ```json
  { "action": "simulate|score|coach" }
  ```
- **Response:** `200 OK` — Updated credit balance

---

## Cron Jobs

Scheduled tasks run via Vercel Cron. Due to the **Hobby plan 2-cron limit**, tasks are consolidated into two dispatcher routes.

### Dispatcher Routes

#### `GET /cron/maintenance` — Daily at 02:30 UTC
**File:** `app/api/cron/maintenance/route.js`

Dispatches:
1. **db-keepalive** (`app/api/cron/db-keepalive/route.js`) — Pings MongoDB Atlas to prevent free-tier pause. Uses its own short-lived connection.
2. **purge-conversations** (`app/api/cron/purge-conversations/route.js`) — DPDP-compliant data retention enforcement via `enforceRetention()`.

#### `GET /cron/business` — Daily at 07:00 UTC
**File:** `app/api/cron/business/route.js`

Dispatches:
1. **sync-deal-outcomes** (`app/api/cron/sync-deal-outcomes/route.js`) — Syncs CRM deal outcomes back to RepReady sessions for the revenue-impact feedback loop.
2. **practice-reminders** (`app/api/cron/practice-reminders/route.js`) — Sends practice reminder notifications via configured webhooks (Slack, Teams).

### Cron Authentication

All cron routes verify the `CRON_SECRET` header matches the `CRON_SECRET` env var (set by Vercel).

---

## Architecture Notes

- **Catch-all routing:** Most API logic lives in `app/api/[[...path]]/route.js` (~6,700 lines). This single file handles ~60+ route patterns using `if/else` on the extracted path.
- **Database:** MongoDB Atlas (M0, ap-south-1 Mumbai). Connection managed by `lib/db.mjs`.
- **AI model:** Gemini 2.5 Flash for all scoring, coaching, and simulation endpoints.
- **Payments:** Paddle integration exists but is marked DO NOT TOUCH in CLAUDE.md.
- **Logging:** Structured JSON logging via `lib/logger.mjs` for Vercel log drain compatibility.
- **Prompt security:** `lib/promptSanitizer.mjs` strips injection attempts from user-supplied content before Gemini calls.
- **Data encryption:** Field-level encryption via `lib/encryption.mjs` for PII at rest.
