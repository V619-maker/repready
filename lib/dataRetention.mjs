/**
 * Data Retention & Right-to-Deletion for RepReady
 *
 * Covers DPDP (India's Digital Personal Data Protection Act) and
 * general data-protection compliance:
 *
 * 1. Retention policies — auto-purge stale data beyond retention windows
 * 2. Right-to-deletion — delete all personal data for a given user email
 * 3. Data export — portable dump of a user's personal data (JSON)
 *
 * Collections and what personal data they hold:
 *   sessions       — userEmail, orgId, transcript, evaluation, scores
 *   realCalls      — userEmail, orgId, transcript, analysis
 *   scoreResults   — userEmail (via session), scoring details
 *   assignments    — repEmail (the assigned rep), createdBy
 *   auditLogs      — actor (email of who performed action)
 *   orgCriteria    — updatedBy (admin email)
 *   workspaceSettings — updatedBy, connectedBy (admin emails)
 *   productDocs    — uploadedBy (admin email)
 *   scenarios      — createdBy (admin email)
 *   assignmentRules — createdBy (admin email)
 *   rateLimits     — key contains userId/email (auto-expires via TTL)
 *   lmsConfig      — updatedBy (admin email)
 *   ssoConfig      — updatedBy (admin email)
 */

// ── Retention windows (days) ──────────────────────────────────────────────
// These are defaults. Orgs can override via workspaceSettings.retention.
export const DEFAULT_RETENTION = {
  sessions: 365,       // Practice sessions — 1 year
  realCalls: 365,      // Real call recordings/transcripts — 1 year
  scoreResults: 365,   // Scoring results — 1 year
  auditLogs: 730,      // Audit logs — 2 years (compliance)
  assignments: 180,    // Completed assignments — 6 months
}

// ── Right-to-deletion ─────────────────────────────────────────────────────

/**
 * Delete ALL personal data for a given user email across all collections.
 * Returns a summary of what was deleted.
 *
 * This covers:
 * - Direct data: sessions, realCalls, scoreResults, assignments owned by user
 * - References: audit log entries where user was the actor
 * - Admin references: updatedBy/createdBy/connectedBy fields (anonymized, not deleted)
 *
 * Things NOT deleted (org-level config that outlives a user):
 * - orgCriteria, workspaceSettings, productDocs, scenarios, assignmentRules
 *   → These belong to the org, not the user. Admin email references in these
 *     are anonymized to "[deleted]" rather than deleting the whole document.
 *
 * @param {import('mongodb').Db} db
 * @param {string} userEmail - email to delete data for (case-insensitive)
 * @returns {Promise<object>} - deletion summary
 */
export async function deleteUserData(db, userEmail) {
  const email = userEmail.toLowerCase()
  const summary = { email, deletedAt: new Date().toISOString(), collections: {} }

  // 1. Delete user's practice sessions
  const sessionsResult = await db.collection('sessions').deleteMany({
    userEmail: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') }
  })
  summary.collections.sessions = sessionsResult.deletedCount

  // 2. Delete user's real calls
  const realCallsResult = await db.collection('realCalls').deleteMany({
    userEmail: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') }
  })
  summary.collections.realCalls = realCallsResult.deletedCount

  // 3. Delete score results linked to user's sessions
  // scoreResults reference sessions by sessionId. Since we just deleted
  // the sessions, we delete scoreResults where the userEmail matches.
  const scoreResultsResult = await db.collection('scoreResults').deleteMany({
    userEmail: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') }
  })
  summary.collections.scoreResults = scoreResultsResult.deletedCount

  // 4. Delete assignments where user was the rep
  const assignmentsResult = await db.collection('assignments').deleteMany({
    repEmail: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') }
  })
  summary.collections.assignments = assignmentsResult.deletedCount

  // 5. Anonymize audit log entries where user was the actor
  // We keep the audit log structure for compliance but remove PII
  // Note: insertAuditLog() writes `actorEmail`; older/DPDP records may use `actor`.
  const emailRegex = new RegExp(`^${escapeRegex(email)}$`, 'i')
  const auditResult = await db.collection('auditLogs').updateMany(
    { $or: [{ actorEmail: emailRegex }, { actor: emailRegex }] },
    { $set: { actorEmail: '[deleted]', actor: '[deleted]', anonymizedAt: new Date().toISOString() } }
  )
  await db.collection('auditLogs').updateMany(
    { 'details.targetEmail': emailRegex },
    { $set: { 'details.targetEmail': '[deleted]' } }
  )
  summary.collections.auditLogs = { anonymized: auditResult.modifiedCount }

  // 6. Anonymize admin references in org-level docs
  // These documents belong to the org, not the user, so we just scrub
  // the email references rather than deleting the whole doc.
  const adminCollections = [
    'orgCriteria', 'workspaceSettings', 'productDocs',
    'scenarios', 'assignmentRules', 'lmsConfig', 'ssoConfig'
  ]
  const adminFields = ['updatedBy', 'createdBy', 'connectedBy', 'uploadedBy']

  let adminAnonymized = 0
  for (const colName of adminCollections) {
    const filter = { $or: adminFields.map(f => ({
      [f]: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') }
    })) }
    const update = {}
    for (const f of adminFields) {
      update[f] = '[deleted]'
    }
    // Only update fields that actually match — using individual updateMany per field
    for (const f of adminFields) {
      const result = await db.collection(colName).updateMany(
        { [f]: { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') } },
        { $set: { [f]: '[deleted]' } }
      )
      adminAnonymized += result.modifiedCount
    }
  }
  summary.collections.adminReferences = { anonymized: adminAnonymized }

  // 7. Delete rate limit entries (these also auto-expire via TTL)
  const rateLimitResult = await db.collection('rateLimits').deleteMany({
    bucket: { $regex: new RegExp(escapeRegex(email), 'i') }
  })
  summary.collections.rateLimits = rateLimitResult.deletedCount

  return summary
}

// ── Data export (portability) ─────────────────────────────────────────────

/**
 * Export all personal data for a given user email (data portability).
 * Returns a JSON-serializable object with all the user's data.
 *
 * @param {import('mongodb').Db} db
 * @param {string} userEmail
 * @returns {Promise<object>}
 */
export async function exportUserData(db, userEmail) {
  const email = userEmail.toLowerCase()
  const emailRegex = { $regex: new RegExp(`^${escapeRegex(email)}$`, 'i') }

  const [sessions, realCalls, scoreResults, assignments, auditLogs] = await Promise.all([
    db.collection('sessions').find({ userEmail: emailRegex }).toArray(),
    db.collection('realCalls').find({ userEmail: emailRegex }).toArray(),
    db.collection('scoreResults').find({ userEmail: emailRegex }).toArray(),
    db.collection('assignments').find({ repEmail: emailRegex }).toArray(),
    db.collection('auditLogs').find({ $or: [{ actorEmail: emailRegex }, { actor: emailRegex }] }).toArray(),
  ])

  return {
    exportedAt: new Date().toISOString(),
    email,
    data: {
      sessions: sessions.map(stripMongoId),
      realCalls: realCalls.map(stripMongoId),
      scoreResults: scoreResults.map(stripMongoId),
      assignments: assignments.map(stripMongoId),
      auditLogs: auditLogs.map(stripMongoId),
    },
    counts: {
      sessions: sessions.length,
      realCalls: realCalls.length,
      scoreResults: scoreResults.length,
      assignments: assignments.length,
      auditLogs: auditLogs.length,
    }
  }
}

// ── Retention enforcement ─────────────────────────────────────────────────

/**
 * Purge data older than retention windows. Run via cron (daily).
 *
 * @param {import('mongodb').Db} db
 * @param {object} [overrides] - per-collection day overrides
 * @returns {Promise<object>} - purge summary
 */
export async function enforceRetention(db, overrides = {}) {
  const retention = { ...DEFAULT_RETENTION, ...overrides }
  const summary = { enforcedAt: new Date().toISOString(), purged: {} }

  for (const [collection, days] of Object.entries(retention)) {
    if (!days || days <= 0) continue
    const cutoff = new Date()
    cutoff.setDate(cutoff.getDate() - days)

    // Use createdAt for most collections; auditLogs uses createdAt (insertAuditLog) or ts (legacy/DPDP)
    const cutoffIso = cutoff.toISOString()
    const filter = collection === 'auditLogs'
      ? { $or: [{ createdAt: { $lt: cutoffIso } }, { ts: { $lt: cutoffIso } }] }
      : { createdAt: { $lt: cutoffIso } }

    try {
      const result = await db.collection(collection).deleteMany(filter)
      summary.purged[collection] = result.deletedCount
    } catch (err) {
      console.error(`[retention] Failed to purge ${collection}:`, err.message)
      summary.purged[collection] = { error: err.message }
    }
  }

  return summary
}

// ── Helpers ───────────────────────────────────────────────────────────────

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripMongoId(doc) {
  const { _id, ...rest } = doc
  return rest
}
