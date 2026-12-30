'use client'
import { useUser } from '@clerk/nextjs'
import { useEffect, useState } from 'react'
import Link from 'next/link'

const TABS = ['overview', 'users', 'audit', 'integrations', 'sso']
const TAB_LABELS = { overview: 'Org Settings', users: 'User Management', audit: 'Audit Logs', integrations: 'Integrations', sso: 'SSO & Security' }

const SSO_PROVIDERS = ['', 'Okta', 'Azure AD', 'Google Workspace', 'OneLogin', 'Auth0', 'PingIdentity', 'Other']

export default function PageClient() {
  const { user, isLoaded } = useUser()
  const [tab, setTab] = useState('overview')

  // Org settings state
  const [orgSettings, setOrgSettings] = useState(null)
  const [orgLoading, setOrgLoading] = useState(true)
  const [orgSaving, setOrgSaving] = useState(false)
  const [orgForm, setOrgForm] = useState({ orgName: '', minSessionsPerWeek: 0, minScore: 0, features: {} })

  // Users state
  const [reps, setReps] = useState([])
  const [repsLoading, setRepsLoading] = useState(true)
  const [roleChanging, setRoleChanging] = useState(null)

  // Audit logs state
  const [logs, setLogs] = useState([])
  const [logsPagination, setLogsPagination] = useState({ page: 1, total: 0, totalPages: 1 })
  const [logsLoading, setLogsLoading] = useState(true)
  const [logsFilter, setLogsFilter] = useState('')
  const [logsDays, setLogsDays] = useState(90)

  // SSO state
  const [ssoConfig, setSsoConfig] = useState(null)
  const [ssoLoading, setSsoLoading] = useState(true)
  const [ssoSaving, setSsoSaving] = useState(false)
  const [ssoForm, setSsoForm] = useState({ ssoEnabled: false, ssoProvider: '', ssoEnforced: false, allowedDomains: '', sessionMaxHours: 24, mfaRequired: false })

  // Integration health state
  const [integrationHealth, setIntegrationHealth] = useState(null)
  const [integrationLoading, setIntegrationLoading] = useState(false)

  // Export state
  const [exporting, setExporting] = useState(false)

  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    if (!isLoaded) return
    if (!user) { window.location.href = '/sign-in'; return }
    const role = user.publicMetadata?.role
    if (role !== 'manager') { window.location.href = '/dashboard'; return }
    fetchOrgSettings()
    fetchReps()
    fetchLogs(1)
    fetchSsoConfig()
  }, [isLoaded, user])

  useEffect(() => {
    if (tab === 'integrations' && !integrationHealth && !integrationLoading) {
      fetchIntegrationHealth()
    }
  }, [tab])

  async function fetchOrgSettings() {
    setOrgLoading(true)
    try {
      const res = await fetch('/api/admin/org-settings')
      if (!res.ok) throw new Error('Failed to load')
      const data = await res.json()
      setOrgSettings(data)
      setOrgForm({
        orgName: data.orgName || '',
        minSessionsPerWeek: data.practiceRequirements?.minSessionsPerWeek || 0,
        minScore: data.practiceRequirements?.minScore || 0,
        features: data.features || {},
      })
    } catch (e) { setError(e.message) }
    setOrgLoading(false)
  }

  async function saveOrgSettings() {
    setOrgSaving(true); setError(''); setSuccess('')
    try {
      const res = await fetch('/api/admin/org-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orgName: orgForm.orgName,
          practiceRequirements: { minSessionsPerWeek: orgForm.minSessionsPerWeek, minScore: orgForm.minScore },
          features: orgForm.features,
        })
      })
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Save failed') }
      const data = await res.json()
      setOrgSettings(data)
      setSuccess('Organization settings saved.')
    } catch (e) { setError(e.message) }
    setOrgSaving(false)
  }

  async function fetchReps() {
    setRepsLoading(true)
    try {
      const res = await fetch('/api/admin/reps')
      if (!res.ok) throw new Error('Failed to load reps')
      const data = await res.json()
      setReps(data.reps || [])
    } catch (e) { setError(e.message) }
    setRepsLoading(false)
  }

  async function changeRole(email, newRole) {
    setRoleChanging(email); setError(''); setSuccess('')
    try {
      const res = await fetch('/api/admin/reps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetEmail: email, newRole })
      })
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Failed') }
      setSuccess(`${email} is now a ${newRole}.`)
      fetchReps()
    } catch (e) { setError(e.message) }
    setRoleChanging(null)
  }

  async function fetchLogs(page) {
    setLogsLoading(true)
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25', days: String(logsDays) })
      if (logsFilter) params.set('action', logsFilter)
      const res = await fetch(`/api/admin/audit-logs?${params}`)
      if (!res.ok) throw new Error('Failed to load audit logs')
      const data = await res.json()
      setLogs(data.logs || [])
      setLogsPagination(data.pagination || { page: 1, total: 0, totalPages: 1 })
    } catch (e) { setError(e.message) }
    setLogsLoading(false)
  }

  async function fetchSsoConfig() {
    setSsoLoading(true)
    try {
      const res = await fetch('/api/admin/sso-config')
      if (!res.ok) throw new Error('Failed to load SSO config')
      const data = await res.json()
      setSsoConfig(data)
      setSsoForm({
        ssoEnabled: data.ssoEnabled || false,
        ssoProvider: data.ssoProvider || '',
        ssoEnforced: data.ssoEnforced || false,
        allowedDomains: (data.allowedDomains || []).join(', '),
        sessionMaxHours: data.sessionMaxHours || 24,
        mfaRequired: data.mfaRequired || false,
      })
    } catch (e) { setError(e.message) }
    setSsoLoading(false)
  }

  async function saveSsoConfig() {
    setSsoSaving(true); setError(''); setSuccess('')
    try {
      const res = await fetch('/api/admin/sso-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...ssoForm,
          allowedDomains: ssoForm.allowedDomains.split(',').map(d => d.trim()).filter(Boolean),
        })
      })
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Save failed') }
      setSuccess('SSO configuration saved.')
      fetchSsoConfig()
    } catch (e) { setError(e.message) }
    setSsoSaving(false)
  }

  async function fetchIntegrationHealth() {
    setIntegrationLoading(true)
    try {
      const res = await fetch('/api/admin/integration-health')
      if (!res.ok) throw new Error('Failed to load integration health')
      const data = await res.json()
      setIntegrationHealth(data)
    } catch (e) { setError(e.message) }
    setIntegrationLoading(false)
  }

  async function exportAuditLogs(format) {
    setExporting(true); setError('')
    try {
      const params = new URLSearchParams({ format, days: String(logsDays), limit: '10000' })
      if (logsFilter) params.set('action', logsFilter)
      const res = await fetch(`/api/admin/audit-logs/export?${params}`)
      if (!res.ok) throw new Error('Export failed')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `audit-logs.${format}`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setSuccess(`Audit logs exported as ${format.toUpperCase()}.`)
    } catch (e) { setError(e.message) }
    setExporting(false)
  }

  if (!isLoaded) return <div style={{ color: '#fff', padding: 40 }}>Loading…</div>

  const NAV_LINKS = [
    { href: '/dashboard', label: 'HOME' },
    { href: '/dashboard/insights', label: 'INSIGHTS' },
    { href: '/dashboard/revenue', label: 'REVENUE' },
    { href: '/dashboard/coaching', label: 'COACHING' },
    { href: '/dashboard/benchmarks', label: 'BENCHMARKS' },
    { href: '/dashboard/correlation', label: 'CORRELATION' },
    { href: '/dashboard/assignments', label: 'ASSIGNMENTS' },
    { href: '/dashboard/lms', label: 'LMS' },
  ]

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#e0e0e0', fontFamily: "'Inter', system-ui, sans-serif" }}>
      {/* Nav */}
      <div style={{ padding: '18px 32px 0', display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: 14 }}>
        <span style={{ fontWeight: 700, fontSize: 18, color: '#5e6ad2', letterSpacing: '-0.02em' }}>RepReady</span>
        <span style={{ color: '#ffd700', fontWeight: 700, fontSize: 13, letterSpacing: '0.12em', borderLeft: '1px solid rgba(255,255,255,0.1)', paddingLeft: 14 }}>ADMIN</span>
        <div style={{ display: 'flex', gap: 14, marginLeft: 'auto' }}>
          {NAV_LINKS.map(l => (
            <Link key={l.href} href={l.href} style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>{l.label}</Link>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div style={{ padding: '20px 32px 0', display: 'flex', gap: 0, borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
        {TABS.map(t => (
          <button key={t} onClick={() => { setTab(t); setError(''); setSuccess('') }}
            style={{
              padding: '10px 22px', background: 'none', border: 'none', borderBottom: tab === t ? '2px solid #5e6ad2' : '2px solid transparent',
              color: tab === t ? '#5e6ad2' : 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 13, fontWeight: 600, letterSpacing: '0.05em',
              transition: 'color 0.15s'
            }}>
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      {/* Messages */}
      {error && <div style={{ margin: '16px 32px 0', padding: '10px 16px', background: 'rgba(232,69,69,0.12)', border: '1px solid rgba(232,69,69,0.3)', borderRadius: 8, color: '#e84545', fontSize: 13 }}>{error}</div>}
      {success && <div style={{ margin: '16px 32px 0', padding: '10px 16px', background: 'rgba(74,222,128,0.12)', border: '1px solid rgba(74,222,128,0.3)', borderRadius: 8, color: '#4ade80', fontSize: 13 }}>{success}</div>}

      <div style={{ padding: '24px 32px 48px' }}>

        {/* ── Org Settings ── */}
        {tab === 'overview' && (
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: '#fff', margin: '0 0 20px' }}>Organization Settings</h2>
            {orgLoading ? <p style={{ color: 'rgba(255,255,255,0.4)' }}>Loading…</p> : (
              <div style={{ display: 'grid', gap: 20, maxWidth: 560 }}>
                <div>
                  <label style={labelStyle}>Organization Name</label>
                  <input style={inputStyle} value={orgForm.orgName} onChange={e => setOrgForm(f => ({ ...f, orgName: e.target.value }))} placeholder="Your company name" />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                  <div>
                    <label style={labelStyle}>Min Sessions / Week</label>
                    <input style={inputStyle} type="number" min={0} max={20} value={orgForm.minSessionsPerWeek} onChange={e => setOrgForm(f => ({ ...f, minSessionsPerWeek: parseInt(e.target.value, 10) || 0 }))} />
                  </div>
                  <div>
                    <label style={labelStyle}>Min Passing Score</label>
                    <input style={inputStyle} type="number" min={0} max={100} value={orgForm.minScore} onChange={e => setOrgForm(f => ({ ...f, minScore: parseInt(e.target.value, 10) || 0 }))} />
                  </div>
                </div>

                <div>
                  <label style={labelStyle}>Feature Toggles</label>
                  <div style={{ display: 'grid', gap: 10, marginTop: 8 }}>
                    {['benchmarksEnabled', 'coachingEnabled', 'correlationEnabled', 'assignmentsEnabled', 'lmsEnabled'].map(f => (
                      <label key={f} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                        <input type="checkbox" checked={orgForm.features[f] !== false}
                          onChange={e => setOrgForm(prev => ({ ...prev, features: { ...prev.features, [f]: e.target.checked } }))} />
                        <span style={{ color: 'rgba(255,255,255,0.75)' }}>{f.replace('Enabled', '').replace(/([A-Z])/g, ' $1').trim()}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <button onClick={saveOrgSettings} disabled={orgSaving} style={btnStyle}>
                  {orgSaving ? 'Saving…' : 'Save Settings'}
                </button>

                {orgSettings?.updatedAt && (
                  <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', margin: 0 }}>Last updated: {new Date(orgSettings.updatedAt).toLocaleString()}</p>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── User Management ── */}
        {tab === 'users' && (
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: '#fff', margin: '0 0 20px' }}>User Management</h2>
            {repsLoading ? <p style={{ color: 'rgba(255,255,255,0.4)' }}>Loading…</p> : reps.length === 0 ? (
              <p style={{ color: 'rgba(255,255,255,0.4)' }}>No reps found. Users appear here after their first practice session.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                      <th style={thStyle}>Email</th>
                      <th style={thStyle}>Sessions</th>
                      <th style={thStyle}>Avg Score</th>
                      <th style={thStyle}>Last Active</th>
                      <th style={thStyle}>Role</th>
                      <th style={thStyle}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reps.map(r => (
                      <tr key={r.userEmail} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <td style={tdStyle}>{r.userEmail}</td>
                        <td style={tdStyle}>{r.totalSessions}</td>
                        <td style={tdStyle}>
                          <span style={{ color: (r.avgScore || 0) >= 70 ? '#4ade80' : (r.avgScore || 0) >= 50 ? '#ffd700' : '#e84545' }}>
                            {(r.avgScore || 0).toFixed(1)}
                          </span>
                        </td>
                        <td style={tdStyle}>{r.lastSessionAt ? new Date(r.lastSessionAt).toLocaleDateString() : '—'}</td>
                        <td style={tdStyle}>
                          <span style={{
                            padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                            background: r.role === 'manager' ? 'rgba(255,215,0,0.15)' : 'rgba(94,106,210,0.12)',
                            color: r.role === 'manager' ? '#ffd700' : '#5e6ad2',
                          }}>
                            {r.role || 'unknown'}
                          </span>
                        </td>
                        <td style={tdStyle}>
                          {r.role === 'rep' && (
                            <button onClick={() => changeRole(r.userEmail, 'manager')} disabled={roleChanging === r.userEmail}
                              style={{ ...smallBtnStyle, color: '#ffd700', borderColor: 'rgba(255,215,0,0.3)' }}>
                              {roleChanging === r.userEmail ? '…' : 'Promote'}
                            </button>
                          )}
                          {r.role === 'manager' && r.userEmail !== user?.primaryEmailAddress?.emailAddress && (
                            <button onClick={() => changeRole(r.userEmail, 'rep')} disabled={roleChanging === r.userEmail}
                              style={{ ...smallBtnStyle, color: '#e84545', borderColor: 'rgba(232,69,69,0.3)' }}>
                              {roleChanging === r.userEmail ? '…' : 'Demote'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── Audit Logs ── */}
        {tab === 'audit' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '0 0 20px', flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: 20, fontWeight: 700, color: '#fff', margin: 0 }}>Audit Logs</h2>
              <select value={logsFilter} onChange={e => { setLogsFilter(e.target.value); setTimeout(() => fetchLogs(1), 0) }}
                style={{ ...inputStyle, width: 200, padding: '6px 10px' }}>
                <option value="">All actions</option>
                <option value="rep.role_changed">Role changes</option>
                <option value="criteria.updated">Criteria updates</option>
                <option value="criteria.reset">Criteria reset</option>
                <option value="integration.configured">Integration configured</option>
                <option value="integration.removed">Integration removed</option>
                <option value="lms.config_updated">LMS config</option>
                <option value="org.settings_updated">Org settings</option>
                <option value="sso.config_updated">SSO config</option>
              </select>
              <select value={logsDays} onChange={e => { setLogsDays(parseInt(e.target.value, 10)); setTimeout(() => fetchLogs(1), 0) }}
                style={{ ...inputStyle, width: 120, padding: '6px 10px' }}>
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
                <option value={180}>Last 180 days</option>
                <option value={365}>Last year</option>
              </select>
              <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
                <button onClick={() => exportAuditLogs('csv')} disabled={exporting} style={{ ...smallBtnStyle, color: '#5e6ad2', borderColor: 'rgba(94,106,210,0.3)' }}>
                  {exporting ? '…' : '↓ CSV'}
                </button>
                <button onClick={() => exportAuditLogs('json')} disabled={exporting} style={{ ...smallBtnStyle, color: '#5e6ad2', borderColor: 'rgba(94,106,210,0.3)' }}>
                  {exporting ? '…' : '↓ JSON'}
                </button>
              </div>
            </div>

            {logsLoading ? <p style={{ color: 'rgba(255,255,255,0.4)' }}>Loading…</p> : logs.length === 0 ? (
              <p style={{ color: 'rgba(255,255,255,0.4)' }}>No audit log entries found for the selected filters.</p>
            ) : (
              <>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                        <th style={thStyle}>Timestamp</th>
                        <th style={thStyle}>Action</th>
                        <th style={thStyle}>Actor</th>
                        <th style={thStyle}>Details</th>
                        <th style={thStyle}>IP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.map(log => (
                        <tr key={log._id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                          <td style={tdStyle}>{new Date(log.createdAt).toLocaleString()}</td>
                          <td style={tdStyle}>
                            <span style={{ padding: '2px 8px', borderRadius: 8, fontSize: 11, fontWeight: 600, background: 'rgba(94,106,210,0.12)', color: '#5e6ad2' }}>
                              {log.action}
                            </span>
                          </td>
                          <td style={tdStyle}>{log.actorEmail}</td>
                          <td style={{ ...tdStyle, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {formatDetails(log.details)}
                          </td>
                          <td style={{ ...tdStyle, color: 'rgba(255,255,255,0.3)', fontSize: 11 }}>{log.ip}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {logsPagination.totalPages > 1 && (
                  <div style={{ display: 'flex', gap: 10, marginTop: 16, alignItems: 'center' }}>
                    <button disabled={logsPagination.page <= 1} onClick={() => fetchLogs(logsPagination.page - 1)} style={smallBtnStyle}>← Prev</button>
                    <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>Page {logsPagination.page} of {logsPagination.totalPages} ({logsPagination.total} entries)</span>
                    <button disabled={logsPagination.page >= logsPagination.totalPages} onClick={() => fetchLogs(logsPagination.page + 1)} style={smallBtnStyle}>Next →</button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ── Integrations ── */}
        {tab === 'integrations' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '0 0 20px' }}>
              <h2 style={{ fontSize: 20, fontWeight: 700, color: '#fff', margin: 0 }}>Integration Health</h2>
              <button onClick={fetchIntegrationHealth} disabled={integrationLoading} style={{ ...smallBtnStyle, color: '#5e6ad2', borderColor: 'rgba(94,106,210,0.3)' }}>
                {integrationLoading ? 'Checking…' : '↻ Refresh'}
              </button>
            </div>
            <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', margin: '0 0 20px' }}>
              Verify that CRM and call-recording integrations can connect. Click Refresh to run a live health check.
            </p>
            {!integrationHealth ? (
              <p style={{ color: 'rgba(255,255,255,0.4)' }}>Click Refresh to check integration health.</p>
            ) : (
              <div style={{ display: 'grid', gap: 16, maxWidth: 560 }}>
                {/* CRM */}
                <div style={{ padding: 16, borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: integrationHealth.crm?.ok ? '#00e68a' : integrationHealth.crm?.configured ? '#ffb347' : 'rgba(255,255,255,0.15)' }} />
                    <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>CRM</span>
                    {integrationHealth.crm?.provider && (
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textTransform: 'capitalize' }}>{integrationHealth.crm.provider}</span>
                    )}
                  </div>
                  <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', margin: 0 }}>
                    {integrationHealth.crm?.ok ? 'Connected and responding.' : integrationHealth.crm?.configured ? `Configured but failing: ${integrationHealth.crm.error || 'unknown error'}` : 'Not configured.'}
                  </p>
                </div>

                {/* Gong */}
                <div style={{ padding: 16, borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: integrationHealth.gong?.ok ? '#00e68a' : integrationHealth.gong?.configured ? '#ffb347' : 'rgba(255,255,255,0.15)' }} />
                    <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>Gong</span>
                  </div>
                  <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', margin: 0 }}>
                    {integrationHealth.gong?.ok ? 'Connected and responding.' : integrationHealth.gong?.configured ? `Configured but failing: ${integrationHealth.gong.error || 'unknown error'}` : 'Not configured.'}
                  </p>
                </div>

                <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', margin: 0 }}>
                  Last checked: {new Date().toLocaleTimeString()}
                </p>
              </div>
            )}
          </div>
        )}

        {/* ── SSO & Security ── */}
        {tab === 'sso' && (
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: '#fff', margin: '0 0 6px' }}>SSO & Security Settings</h2>
            <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', margin: '0 0 20px' }}>
              Configure single sign-on and authentication policies. SSO is handled by Clerk — these settings control enforcement and session policies.
            </p>
            {ssoLoading ? <p style={{ color: 'rgba(255,255,255,0.4)' }}>Loading…</p> : (
              <div style={{ display: 'grid', gap: 20, maxWidth: 560 }}>
                <div>
                  <label style={labelStyle}>SSO Provider</label>
                  <select style={inputStyle} value={ssoForm.ssoProvider} onChange={e => setSsoForm(f => ({ ...f, ssoProvider: e.target.value }))}>
                    {SSO_PROVIDERS.map(p => <option key={p} value={p}>{p || '— Not configured —'}</option>)}
                  </select>
                </div>

                <div style={{ display: 'grid', gap: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                    <input type="checkbox" checked={ssoForm.ssoEnabled} onChange={e => setSsoForm(f => ({ ...f, ssoEnabled: e.target.checked }))} />
                    <span style={{ color: 'rgba(255,255,255,0.75)' }}>Enable SSO</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                    <input type="checkbox" checked={ssoForm.ssoEnforced} onChange={e => setSsoForm(f => ({ ...f, ssoEnforced: e.target.checked }))} />
                    <span style={{ color: 'rgba(255,255,255,0.75)' }}>Enforce SSO (block password login)</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                    <input type="checkbox" checked={ssoForm.mfaRequired} onChange={e => setSsoForm(f => ({ ...f, mfaRequired: e.target.checked }))} />
                    <span style={{ color: 'rgba(255,255,255,0.75)' }}>Require MFA for all users</span>
                  </label>
                </div>

                <div>
                  <label style={labelStyle}>Allowed Email Domains (comma-separated)</label>
                  <input style={inputStyle} value={ssoForm.allowedDomains} onChange={e => setSsoForm(f => ({ ...f, allowedDomains: e.target.value }))} placeholder="yourcompany.com" />
                </div>

                <div>
                  <label style={labelStyle}>Session Max Duration (hours)</label>
                  <input style={inputStyle} type="number" min={1} max={720} value={ssoForm.sessionMaxHours} onChange={e => setSsoForm(f => ({ ...f, sessionMaxHours: parseInt(e.target.value, 10) || 24 }))} />
                </div>

                <button onClick={saveSsoConfig} disabled={ssoSaving} style={btnStyle}>
                  {ssoSaving ? 'Saving…' : 'Save SSO Config'}
                </button>

                <div style={{ padding: 16, background: 'rgba(255,215,0,0.06)', border: '1px solid rgba(255,215,0,0.15)', borderRadius: 8 }}>
                  <p style={{ fontSize: 12, color: '#ffd700', margin: 0, fontWeight: 600 }}>Enterprise SSO Setup</p>
                  <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', margin: '6px 0 0' }}>
                    To complete SAML/OIDC SSO integration, configure your identity provider in the Clerk dashboard.
                    These settings control the enforcement policy once SSO is active.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function formatDetails(details) {
  if (!details || typeof details !== 'object') return '—'
  const entries = Object.entries(details).filter(([, v]) => v !== undefined)
  if (!entries.length) return '—'
  return entries.map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')
}

const labelStyle = { display: 'block', fontSize: 12, fontWeight: 600, color: 'rgba(255,255,255,0.5)', marginBottom: 6, letterSpacing: '0.04em' }
const inputStyle = { width: '100%', padding: '10px 14px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#fff', fontSize: 14, outline: 'none', boxSizing: 'border-box' }
const btnStyle = { padding: '12px 28px', background: 'linear-gradient(135deg, #5e6ad2 0%, #0090a0 100%)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer', letterSpacing: '0.02em' }
const smallBtnStyle = { padding: '4px 12px', background: 'none', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontSize: 12 }
const thStyle = { textAlign: 'left', padding: '10px 14px', fontSize: 11, fontWeight: 600, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.08em', textTransform: 'uppercase' }
const tdStyle = { padding: '10px 14px', fontSize: 13, color: 'rgba(255,255,255,0.75)' }
