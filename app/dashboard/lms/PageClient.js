'use client'
import { useUser } from '@clerk/nextjs'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useEffect, useState, useCallback } from 'react'

const LMS_NAMES = [
  { value: '', label: 'Select LMS...' },
  { value: 'moodle', label: 'Moodle' },
  { value: 'canvas', label: 'Canvas LMS' },
  { value: 'blackboard', label: 'Blackboard' },
  { value: 'cornerstone', label: 'Cornerstone OnDemand' },
  { value: 'successfactors', label: 'SAP SuccessFactors' },
  { value: 'docebo', label: 'Docebo' },
  { value: 'talentlms', label: 'TalentLMS' },
  { value: 'absorb', label: 'Absorb LMS' },
  { value: 'other', label: 'Other' },
]

export default function LmsPage() {
  const { user, isLoaded } = useUser()
  const router = useRouter()
  const [config, setConfig] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [xapiLoading, setXapiLoading] = useState(false)
  const [xapiResult, setXapiResult] = useState(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [form, setForm] = useState({
    lmsName: '',
    xapiEndpoint: '',
    xapiKey: '',
    xapiEnabled: false,
    autoSync: false,
  })

  useEffect(() => {
    if (isLoaded && (!user || !['manager', 'admin'].includes(user.publicMetadata?.role))) {
      router.replace('/dashboard')
    }
  }, [isLoaded, user, router])

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/lms/config')
      if (!res.ok) throw new Error('Failed to load config')
      const data = await res.json()
      if (data.config) {
        setConfig(data.config)
        setForm({
          lmsName: data.config.lmsName || '',
          xapiEndpoint: data.config.xapiEndpoint || '',
          xapiKey: data.config.xapiKey || '',
          xapiEnabled: data.config.xapiEnabled || false,
          autoSync: data.config.autoSync || false,
        })
      }
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (isLoaded && user) fetchConfig() }, [isLoaded, user, fetchConfig])

  async function handleSaveConfig(e) {
    e.preventDefault()
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const res = await fetch('/api/admin/lms/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      if (!res.ok) {
        const d = await res.json()
        throw new Error(d.error || 'Save failed')
      }
      setSuccess('LMS configuration saved.')
      fetchConfig()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  async function handleDownloadScorm() {
    setDownloading(true)
    setError('')
    try {
      const res = await fetch('/api/admin/lms/scorm-package')
      if (!res.ok) throw new Error('Failed to generate SCORM package')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'repready_scorm.zip'
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setSuccess('SCORM package downloaded.')
    } catch (e) {
      setError(e.message)
    } finally {
      setDownloading(false)
    }
  }

  async function handleFetchXapi() {
    setXapiLoading(true)
    setError('')
    setXapiResult(null)
    try {
      const res = await fetch('/api/admin/lms/xapi-statements?days=90')
      if (!res.ok) throw new Error('Failed to fetch xAPI statements')
      const data = await res.json()
      setXapiResult(data)
    } catch (e) {
      setError(e.message)
    } finally {
      setXapiLoading(false)
    }
  }

  if (!isLoaded || loading) {
    return <div style={{ background: '#0a0a0f', minHeight: '100vh', color: '#888', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading...</div>
  }

  const accent = '#00c8e0'
  const gold = '#ffd700'
  const bg = '#0a0a0f'
  const card = '#141420'
  const border = '#1e1e30'
  const green = '#4ade80'

  return (
    <div style={{ background: bg, minHeight: '100vh', color: '#e0e0e0', fontFamily: 'Inter, system-ui, sans-serif' }}>
      <div style={{ maxWidth: 900, margin: '0 auto', padding: '32px 24px' }}>
        {/* Nav */}
        <div style={{ display: 'flex', gap: 16, marginBottom: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <Link href="/dashboard" style={{ fontSize: 11, color: '#888', textDecoration: 'none', letterSpacing: '0.1em' }}>DASHBOARD</Link>
          <Link href="/dashboard/insights" style={{ fontSize: 11, color: '#888', textDecoration: 'none', letterSpacing: '0.1em' }}>INSIGHTS</Link>
          <Link href="/dashboard/benchmarks" style={{ fontSize: 11, color: '#888', textDecoration: 'none', letterSpacing: '0.1em' }}>BENCHMARKS</Link>
          <Link href="/dashboard/correlation" style={{ fontSize: 11, color: '#888', textDecoration: 'none', letterSpacing: '0.1em' }}>REVENUE</Link>
          <Link href="/dashboard/coaching" style={{ fontSize: 11, color: '#888', textDecoration: 'none', letterSpacing: '0.1em' }}>COACHING</Link>
          <Link href="/dashboard/assignments" style={{ fontSize: 11, color: '#888', textDecoration: 'none', letterSpacing: '0.1em' }}>AUTO ASSIGN</Link>
          <span style={{ fontSize: 11, color: accent, letterSpacing: '0.1em', fontWeight: 700 }}>LMS</span>
          {user?.publicMetadata?.role === 'manager' && <Link href="/dashboard/admin" style={{ fontSize: 11, color: '#e84545', textDecoration: 'none', letterSpacing: '0.1em', fontWeight: 700 }}>ADMIN</Link>}
        </div>

        <h1 style={{ fontSize: 28, fontWeight: 700, color: accent, margin: '0 0 8px' }}>LMS Integration</h1>
        <p style={{ color: '#888', fontSize: 13, margin: '0 0 32px' }}>
          Export SCORM 1.2 packages, configure xAPI, and connect your Learning Management System.
        </p>

        {error && <div style={{ background: '#2a1020', border: '1px solid #e84545', borderRadius: 8, padding: '12px 16px', marginBottom: 16, color: '#e84545', fontSize: 13 }}>{error}</div>}
        {success && <div style={{ background: '#102a20', border: `1px solid ${green}`, borderRadius: 8, padding: '12px 16px', marginBottom: 16, color: green, fontSize: 13 }}>{success}</div>}

        {/* SCORM Export Section */}
        <div style={{ background: card, border: `1px solid ${border}`, borderRadius: 12, padding: 24, marginBottom: 24 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: gold, margin: '0 0 8px', letterSpacing: '0.05em' }}>SCORM 1.2 Package</h2>
          <p style={{ color: '#888', fontSize: 13, margin: '0 0 16px' }}>
            Download a SCORM 1.2 compliant ZIP package containing your team's practice data.
            Upload this package to any SCORM-compatible LMS to track completion and scores.
          </p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <button
              onClick={handleDownloadScorm}
              disabled={downloading}
              style={{
                background: accent, color: bg, border: 'none', padding: '10px 24px',
                borderRadius: 6, fontWeight: 600, cursor: downloading ? 'wait' : 'pointer',
                opacity: downloading ? 0.6 : 1, fontSize: 13,
              }}
            >
              {downloading ? 'Generating...' : '↓ Download SCORM Package'}
            </button>
          </div>
        </div>

        {/* xAPI Statements Section */}
        <div style={{ background: card, border: `1px solid ${border}`, borderRadius: 12, padding: 24, marginBottom: 24 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: gold, margin: '0 0 8px', letterSpacing: '0.05em' }}>xAPI Statements</h2>
          <p style={{ color: '#888', fontSize: 13, margin: '0 0 16px' }}>
            Preview xAPI-formatted practice session data. When xAPI forwarding is enabled,
            statements are formatted for your LRS (Learning Record Store).
          </p>
          <button
            onClick={handleFetchXapi}
            disabled={xapiLoading}
            style={{
              background: 'transparent', color: accent, border: `1px solid ${accent}`,
              padding: '10px 24px', borderRadius: 6, fontWeight: 600,
              cursor: xapiLoading ? 'wait' : 'pointer', opacity: xapiLoading ? 0.6 : 1, fontSize: 13,
            }}
          >
            {xapiLoading ? 'Loading...' : 'Preview xAPI Statements (90 days)'}
          </button>

          {xapiResult && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>
                {xapiResult.count} statement{xapiResult.count !== 1 ? 's' : ''} from last {xapiResult.days} days
              </div>
              <div style={{ maxHeight: 300, overflow: 'auto', background: '#0d0d18', borderRadius: 8, padding: 12 }}>
                {xapiResult.statements.slice(0, 10).map((stmt, i) => (
                  <div key={i} style={{ borderBottom: i < 9 ? `1px solid ${border}` : 'none', padding: '8px 0', fontSize: 12 }}>
                    <span style={{ color: accent }}>{stmt.actor.name}</span>
                    <span style={{ color: '#888' }}> {stmt.verb.display['en-US']} </span>
                    <span style={{ color: '#e0e0e0' }}>{stmt.object.definition.name['en-US']}</span>
                    <span style={{ color: stmt.result.score.raw >= 80 ? green : stmt.result.score.raw >= 60 ? '#f5a623' : '#e84545', fontWeight: 700, marginLeft: 8 }}>
                      {stmt.result.score.raw}%
                    </span>
                    <span style={{ color: '#666', marginLeft: 8 }}>{new Date(stmt.timestamp).toLocaleDateString()}</span>
                  </div>
                ))}
                {xapiResult.count > 10 && (
                  <div style={{ color: '#666', fontSize: 11, padding: '8px 0' }}>
                    + {xapiResult.count - 10} more statements
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* LMS Config Section */}
        <div style={{ background: card, border: `1px solid ${border}`, borderRadius: 12, padding: 24 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: gold, margin: '0 0 8px', letterSpacing: '0.05em' }}>LMS Configuration</h2>
          <p style={{ color: '#888', fontSize: 13, margin: '0 0 16px' }}>
            Configure your LMS connection and xAPI forwarding settings.
          </p>
          <form onSubmit={handleSaveConfig}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
              <div>
                <label style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: '0.1em', display: 'block', marginBottom: 4 }}>LMS Platform</label>
                <select
                  value={form.lmsName}
                  onChange={e => setForm(f => ({ ...f, lmsName: e.target.value }))}
                  style={{
                    width: '100%', background: '#0d0d18', border: `1px solid ${border}`,
                    borderRadius: 6, padding: '8px 12px', color: '#e0e0e0', fontSize: 13,
                  }}
                >
                  {LMS_NAMES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
              </div>
              <div>
                <label style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: '0.1em', display: 'block', marginBottom: 4 }}>xAPI Endpoint URL</label>
                <input
                  type="url"
                  placeholder="https://your-lrs.example.com/xapi"
                  value={form.xapiEndpoint}
                  onChange={e => setForm(f => ({ ...f, xapiEndpoint: e.target.value }))}
                  style={{
                    width: '100%', background: '#0d0d18', border: `1px solid ${border}`,
                    borderRadius: 6, padding: '8px 12px', color: '#e0e0e0', fontSize: 13,
                    boxSizing: 'border-box',
                  }}
                />
              </div>
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: '0.1em', display: 'block', marginBottom: 4 }}>xAPI Authorization Key</label>
              <input
                type="password"
                placeholder="Basic or Bearer token for your LRS"
                value={form.xapiKey}
                onChange={e => setForm(f => ({ ...f, xapiKey: e.target.value }))}
                style={{
                  width: '100%', background: '#0d0d18', border: `1px solid ${border}`,
                  borderRadius: 6, padding: '8px 12px', color: '#e0e0e0', fontSize: 13,
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div style={{ display: 'flex', gap: 24, marginBottom: 20 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={form.xapiEnabled}
                  onChange={e => setForm(f => ({ ...f, xapiEnabled: e.target.checked }))}
                  style={{ accentColor: accent }}
                />
                Enable xAPI forwarding
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={form.autoSync}
                  onChange={e => setForm(f => ({ ...f, autoSync: e.target.checked }))}
                  style={{ accentColor: accent }}
                />
                Auto-sync new sessions
              </label>
            </div>
            <button
              type="submit"
              disabled={saving}
              style={{
                background: accent, color: bg, border: 'none', padding: '10px 24px',
                borderRadius: 6, fontWeight: 600, cursor: saving ? 'wait' : 'pointer',
                opacity: saving ? 0.6 : 1, fontSize: 13,
              }}
            >
              {saving ? 'Saving...' : 'Save Configuration'}
            </button>
            {config?.updatedAt && (
              <span style={{ color: '#666', fontSize: 11, marginLeft: 12 }}>
                Last updated: {new Date(config.updatedAt).toLocaleString()}
              </span>
            )}
          </form>
        </div>
      </div>
    </div>
  )
}
