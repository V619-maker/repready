---
artifact_contract: "ce-handoff/v1"
created_at: "2026-11-30T17:40:00Z"
title: "Next.js 15 migration + JSON-LD fix"
summary: "Two tasks: fix misleading JSON-LD structured data in layout.js, then migrate Next.js 14→15 with React 19 and async request APIs"
keywords: ["next15", "migration", "json-ld", "react19", "security", "dependencies"]
cwd: "/home/claude/repready"
resume_focus: "Fix JSON-LD structured data, then migrate Next.js 14 to 15"
repository: "V619-maker/repready"
repo_root_sha: "c44e7256105348a2134fcddb24f7824106610e57"
branch: "main"
head: "d7b0a22"
---

## Context

RepReady is a B2B sales negotiation simulator. Solo founder, public repo. Stack: Next.js 14 App Router, MongoDB Atlas, Clerk auth, ElevenLabs voice agents, Gemini 2.5 Flash scoring, Vercel Hobby (300s function timeout via Fluid Compute).

Read `CLAUDE.md` (project rules) and `REPREADY_CONTEXT.md` (full architecture, API map, known issues) before starting.

## What's already done

- **Sprint 77 (PR #77, merged):** `npm audit fix` reduced vulnerabilities from 34 (4 critical) → 17 (1 critical). `next` bumped 14.2.3→14.2.35, `@clerk/nextjs` 6.12.8→6.39.10. MongoDB-backed rate limiting added on 5 endpoints via `lib/rateLimit.mjs`.
- **Stacked PRs 62–71:** all merged via PR #71 (`integration/all-stacked`) on Nov 21. No merge needed.
- **PRs 72–75, 77:** all merged. Only PR #76 (`feat/pdf-upload`) remains open — unrelated to this work.

## Remaining critical vulnerability

The last critical npm audit finding is Next.js itself — all versions ≤16.3.0 carry DoS and HTTP request-smuggling CVEs. Currently mitigated by Vercel hosting (vulnerable code paths are in self-hosted HTTP handling). The migration to Next.js 15 is intended to resolve this.

## Task 1: Fix Known Issue 0g — JSON-LD structured data

**File:** `app/layout.js`, lines 39–69

Two `<script type="application/ld+json">` blocks exist:

1. **FAQPage** (line 44): FAQ answers are mostly accurate. The pricing answer says "$49/seat/month with a 5-seat minimum. Volume discounts apply at 15+ seats." — this matches the founder's decision. The scenario answer lists the four real persona names (Richard, Sandra, Priya, Rakesh) — these are real. **However**, the product now also supports custom buyer scenarios (Sprint 71) and real-call import (Sprint 69), neither mentioned.

2. **SoftwareApplication** (line 61): `"price": "49"` with no `"unitText"` for per-seat, no mention of 5-seat minimum. Schema.org `Offer` without `unitText` implies a flat $49, which is misleading.

**What to do (user's decision, not mine):** Either update the SoftwareApplication offer to include `"unitText": "per seat per month"` and add a `"eligibleQuantity"` or similar, or strip both JSON-LD blocks entirely since they add SEO value but carry accuracy risk for a product still evolving. The FAQPage content could also be updated to mention custom scenarios and real-call import. Branch this as a small fix PR.

## Task 2: Next.js 14 → 15 migration

### Breaking changes to handle

1. **React 18 → 19 required.** Check compatibility:
   - `@clerk/nextjs` 6.39.10 — check if 6.x supports React 19 / Next 15, or if 7.x is needed
   - `@elevenlabs/react` — check compatibility (pinned to exact version per Sprint 39 fix)
   - Any other React-dependent packages in `package.json`

2. **Async request APIs.** `cookies()`, `headers()`, `params`, `searchParams` all become async in Next 15. The main file affected is `app/api/[[...path]]/route.js` — this is the catch-all API route handling all backend logic. `headers()` is called in multiple places (CORS handling, IP extraction for rate limiting). `searchParams` may be used in page components. Grep the codebase for all usages:
   - `headers()` in route.js — CORS (`handleCORS`, `applyCorsOriginPolicy`), rate limiting (`getCallerIp`)
   - `cookies()` — check if used anywhere
   - Page components using `params` or `searchParams`

3. **Caching defaults changed.** `fetch()` and route handlers no longer cache by default in Next 15. This project doesn't rely on caching (MongoDB queries, not fetch-based data), but verify.

4. **Middleware changes.** `middleware.js` uses Clerk's `clerkMiddleware` — check Clerk's Next 15 migration guide.

### Approach

1. Create branch `chore/next15-migration` from main
2. Bump `next` to latest 15.x in `package.json`
3. Bump `react` and `react-dom` to 18→19 (or whatever Next 15 requires)
4. Check and bump `@clerk/nextjs` if needed for Next 15 compatibility
5. Check `@elevenlabs/react` compatibility
6. `npm install` and fix any peer dependency conflicts
7. Grep for `headers()`, `cookies()`, `params`, `searchParams` and add `await` where needed
8. Run `npm test` (there are ~400+ test assertions)
9. Run `npx next build` — expect Clerk missing-key warnings (no env vars in workspace), but no compile errors
10. Open PR, note what needs manual testing on Vercel preview

### Known risks

- **Clerk SDK:** if `@clerk/nextjs` 6.x doesn't support Next 15, upgrading to 7.x is another layer of breaking changes (different API surface). Check their docs first.
- **ElevenLabs React SDK:** pinned to exact version for stability (see Sprint 39/40 incident in REPREADY_CONTEXT.md). Upgrading carelessly caused a production outage before.
- **No end-to-end tests against real services.** `npm test` runs unit/integration tests with mocked dependencies. The real risk is runtime regressions only visible with Clerk/Mongo/ElevenLabs/Gemini.

### Wrong paths to avoid

- Don't jump to Next 16 — it's too new, and Clerk/ElevenLabs SDK compatibility is uncertain.
- Don't upgrade `@elevenlabs/react` beyond what's needed — the pinning is intentional (Sprints 39–40).
- Don't use `yarn` for installs even though Vercel's install command uses it — the workspace uses `npm` and `package-lock.json`. The yarn/npm mismatch is a known residual (see Known Issue 0o in REPREADY_CONTEXT.md).

## Authoritative references

- `CLAUDE.md` — project rules (never push to main, always branch+PR, update REPREADY_CONTEXT.md after every task, strip PATs after push)
- `REPREADY_CONTEXT.md` — full architecture, API endpoints, sprint history, known issues. Sprint status table starts ~line 421, known issues ~line 512
- `app/api/[[...path]]/route.js` — catch-all API route, main conflict zone
- `app/layout.js` lines 39–69 — JSON-LD blocks to fix
- `lib/rateLimit.mjs` — rate limiter added in Sprint 77
- `package.json` — current dependency versions

## Verification expectations

- `npm test` should pass with no regressions
- `npx next build` should compile (Clerk missing-key warnings are expected without env vars)
- After deploy to Vercel preview: test sign-in, run a practice session, check `/coach` and `/dashboard`, verify rate limiting still returns 429
