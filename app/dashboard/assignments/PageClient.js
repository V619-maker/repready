'use client'
import { useUser, useOrganization } from '@clerk/nextjs'
import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

const TRIGGER_TYPES = [
  { value: 'skill_below', label: 'Skill drops below threshold' },
  { value: 'overall_below', label: 'Overall score below threshold' },
  { value: 'inactivity', label: 'Inactive for N days' },
  { value: 'regression', label: 'Score regression detected' },
]

const DIMENSIONS = [
  { value: 'discoveryQuality', label: 'Discovery Quality' },
  { value: 'objectionHandling', label: 'Objection Handling' },
  { value: 'priceDefense', label: 'Price Defense' },
  { value: 'smeKnowledge', label: 'SME Knowledge' },
  { value: 'communication', label: 'Communication' },
  { value: 'emotionalResilience', label: 'Emotional Resilience' },
]

const PERSONAS = [
  { value: 'richard', label: 'Richard — Aggressive CFO' },
  { value: 'sandra', label: 'Sandra — Analytical VP' },
  { value: 'priya', label: 'Priya — Skeptical Director' },
  { value: 'rakesh', label: 'Rakesh — Friendly but Tough' },
]

function triggerLabel(type) {
  return TRIGGER_TYPES.find(t => t.value === type)?.label || type
}
function dimLabel(key) {
  return DIMENSIONS.find(d => d.value === key)?.label || key
}
function personaLabel(val) {
  return PERSONAS.find(p => p.value === val)?.label || val
}

export default function AssignmentRulesPage() {
  const { user, isLoaded: userLoaded } = useUser()
  const { organization } = useOrganization()
  const router = useRouter()
  const orgId = organization?.id || user?.publicMetadata?.orgId || ''
  const role = user?.publicMetadata?.role

  const [rules, setRules] = useState([])
  const [loading, setLoading] = useState(true)
  const [evalResult, setEvalResult] = useState(null)
  const [evaluating, setEvaluating] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')

  // Form state
  const [form, setForm] = useState({
    name: '', triggerType: 'skill_below', triggerDimension: 'objectionHandling',
    triggerThreshold: 60, assignmentPersona: 'sandra', assignmentFocus: '',
    assignmentTitle: '', dueDaysFromNow: 7,
  })

  const fetchRules = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/assignment-rules')
      if (!res.ok) throw new Error('Failed to load rules')
      const data = await res.json()
      setRules(data.rules || [])
    } catch { setError('Could not load rules.') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => {
    if (!userLoaded) return
    if (role !== 'manager') { router.push('/dashboard'); return }
    fetchRules()
  }, [userLoaded, role, router, fetchRules])

  async function handleCreate(e) {
    e.preventDefault()
    setCreating(true); setError('')
    try {
      const res = await fetch('/api/admin/assignment-rules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error || 'Failed'); return }
      setShowCreate(false)
      setForm({ name: '', triggerType: 'skill_below', triggerDimension: 'objectionHandling', triggerThreshold: 60, assignmentPersona: 'sandra', assignmentFocus: '', assignmentTitle: '', dueDaysFromNow: 7 })
      await fetchRules()
    } catch { setError('Network error.') }
    finally { setCreating(false) }
  }

  async function handleDelete(id) {
    if (!confirm('Delete this rule?')) return
    await fetch(`/api/admin/assignment-rules?id=${id}`, { method: 'DELETE' })
    await fetchRules()
  }

  async function handleToggle(rule) {
    await fetch('/api/admin/assignment-rules', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: rule.id, enabled: !rule.enabled }),
    })
    await fetchRules()
  }

  async function handleEvaluate() {
    setEvaluating(true); setEvalResult(null); setError('')
    try {
      const res = await fetch('/api/admin/assignment-rules/evaluate', { method: 'POST' })
      const data = await res.json()
      if (!res.ok) { setError(data.error || 'Evaluation failed'); return }
      setEvalResult(data)
      await fetchRules()
    } catch { setError('Network error.') }
    finally { setEvaluating(false) }
  }

  if (!userLoaded || role !== 'manager') return null

  const s = {
    page: { minHeight: '100vh', background: '#0a0a0f', color: '#e0e0e0', fontFamily: "'Inter', system-ui, sans-serif", padding: '24px 20px' },
    header: { maxWidth: 960, margin: '0 auto 32px', display: 'flex', flexDirection: 'column', gap: 16 },
    nav: { display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' },
    title: { fontSize: 28, fontWeight: 700, color: '#fff', margin: 0, letterSpacing: '-0.02em' },
    subtitle: { fontSize: 13, color: 'rgba(255,255,255,0.5)', margin: 0 },
    card: { background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 12, padding: 20, marginBottom: 16 },
    btn: { background: '#5e6ad2', color: '#0a0a0f', border: 'none', borderRadius: 8, padding: '10px 20px', cursor: 'pointer', fontWeight: 600, fontSize: 13 },
    btnDanger: { background: 'transparent', color: '#e84545', border: '1px solid rgba(232,69,69,0.3)', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', fontSize: 12 },
    btnGhost: { background: 'transparent', color: '#5e6ad2', border: '1px solid rgba(94,106,210,0.3)', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', fontSize: 12 },
    input: { background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, padding: '8px 12px', color: '#fff', fontSize: 13, width: '100%' },
    select: { background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, padding: '8px 12px', color: '#fff', fontSize: 13, width: '100%' },
    label: { fontSize: 12, color: 'rgba(255,255,255,0.5)', marginBottom: 4, display: 'block' },
    badge: (enabled) => ({ fontSize: 11, padding: '3px 10px', borderRadius: 20, background: enabled ? 'rgba(74,222,128,0.15)' : 'rgba(255,255,255,0.08)', color: enabled ? '#4ade80' : 'rgba(255,255,255,0.4)' }),
    evalCard: { background: 'rgba(94,106,210,0.08)', border: '1px solid rgba(94,106,210,0.2)', borderRadius: 12, padding: 20, marginBottom: 24 },
  }

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div style={s.nav}>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>{orgId?.toUpperCase()}</span>
          <Link href="/dashboard" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>DASHBOARD →</Link>
          <Link href="/dashboard/insights" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>INSIGHTS →</Link>
          <Link href="/dashboard/coaching" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>COACHING →</Link>
          <Link href="/dashboard/benchmarks" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>BENCHMARKS →</Link>
          <Link href="/dashboard/correlation" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>CORRELATION →</Link>
          <span style={{ fontSize: 11, color: '#5e6ad2', letterSpacing: '0.1em', fontWeight: 700 }}>AUTO ASSIGNMENTS</span>
          <Link href="/dashboard/lms" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>LMS →</Link>
          {role === 'manager' && <Link href="/dashboard/admin" style={{ fontSize: 11, color: '#e84545', textDecoration: 'none', letterSpacing: '0.1em', fontWeight: 700 }}>ADMIN →</Link>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h1 style={s.title}>Automated Practice Assignments</h1>
            <p style={s.subtitle}>Define rules that auto-assign practice when coaching data matches conditions</p>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button style={s.btn} onClick={() => setShowCreate(!showCreate)}>{showCreate ? 'Cancel' : '+ New Rule'}</button>
            <button style={{ ...s.btn, background: evaluating ? '#555' : '#ffd700', color: '#0a0a0f' }} onClick={handleEvaluate} disabled={evaluating}>
              {evaluating ? 'Evaluating...' : 'Run Rules Now'}
            </button>
          </div>
        </div>
      </div>

      <div style={{ maxWidth: 960, margin: '0 auto' }}>
        {error && <div style={{ background: 'rgba(232,69,69,0.1)', border: '1px solid rgba(232,69,69,0.3)', borderRadius: 8, padding: '10px 16px', marginBottom: 16, color: '#e84545', fontSize: 13 }}>{error}</div>}

        {/* Evaluation result */}
        {evalResult && (
          <div style={s.evalCard}>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#5e6ad2', marginBottom: 8 }}>
              Evaluation Complete — {evalResult.created} assignment{evalResult.created !== 1 ? 's' : ''} created from {evalResult.evaluated} rule{evalResult.evaluated !== 1 ? 's' : ''}
            </div>
            {evalResult.details?.length > 0 && (
              <div style={{ marginTop: 12 }}>
                {evalResult.details.map((d, i) => (
                  <div key={i} style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <strong style={{ color: '#4ade80' }}>{d.repEmail}</strong> — {d.ruleName}: {d.reason}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Create Rule Form */}
        {showCreate && (
          <form onSubmit={handleCreate} style={{ ...s.card, border: '1px solid rgba(94,106,210,0.3)' }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#5e6ad2', marginBottom: 16 }}>Create New Rule</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <div>
                <label style={s.label}>Rule Name</label>
                <input style={s.input} placeholder="e.g. Low Objection Handling" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required />
              </div>
              <div>
                <label style={s.label}>Trigger Type</label>
                <select style={s.select} value={form.triggerType} onChange={e => setForm({ ...form, triggerType: e.target.value })}>
                  {TRIGGER_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </div>
              {form.triggerType === 'skill_below' && (
                <div>
                  <label style={s.label}>Dimension</label>
                  <select style={s.select} value={form.triggerDimension} onChange={e => setForm({ ...form, triggerDimension: e.target.value })}>
                    {DIMENSIONS.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label style={s.label}>{form.triggerType === 'inactivity' ? 'Days of Inactivity' : form.triggerType === 'regression' ? 'Min Score Drop (points)' : 'Score Threshold'}</label>
                <input style={s.input} type="number" min={1} max={100} value={form.triggerThreshold} onChange={e => setForm({ ...form, triggerThreshold: Number(e.target.value) })} />
              </div>
              <div>
                <label style={s.label}>Assign Practice With</label>
                <select style={s.select} value={form.assignmentPersona} onChange={e => setForm({ ...form, assignmentPersona: e.target.value })}>
                  {PERSONAS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                </select>
              </div>
              <div>
                <label style={s.label}>Focus Area (optional)</label>
                <input style={s.input} placeholder="e.g. handling pricing pushback" value={form.assignmentFocus} onChange={e => setForm({ ...form, assignmentFocus: e.target.value })} />
              </div>
              <div>
                <label style={s.label}>Assignment Title (optional)</label>
                <input style={s.input} placeholder="Auto-generated if empty" value={form.assignmentTitle} onChange={e => setForm({ ...form, assignmentTitle: e.target.value })} />
              </div>
              <div>
                <label style={s.label}>Due In (days)</label>
                <input style={s.input} type="number" min={1} max={90} value={form.dueDaysFromNow} onChange={e => setForm({ ...form, dueDaysFromNow: Number(e.target.value) })} />
              </div>
            </div>
            <div style={{ marginTop: 16 }}>
              <button type="submit" style={{ ...s.btn, opacity: creating ? 0.6 : 1 }} disabled={creating}>{creating ? 'Creating...' : 'Create Rule'}</button>
            </div>
          </form>
        )}

        {/* Rules List */}
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40, color: 'rgba(255,255,255,0.4)' }}>Loading rules...</div>
        ) : rules.length === 0 ? (
          <div style={{ ...s.card, textAlign: 'center', padding: 48 }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>&#9881;</div>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#fff', marginBottom: 8 }}>No assignment rules yet</div>
            <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', maxWidth: 400, margin: '0 auto' }}>
              Create rules to auto-assign practice sessions when reps&#39; scores drop below thresholds, they go inactive, or their skills regress.
            </div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 12 }}>{rules.length} rule{rules.length !== 1 ? 's' : ''}</div>
            {rules.map(rule => (
              <div key={rule.id} style={{ ...s.card, opacity: rule.enabled ? 1 : 0.6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 600, color: '#fff' }}>{rule.name}</span>
                      <span style={s.badge(rule.enabled)}>{rule.enabled ? 'Active' : 'Paused'}</span>
                    </div>
                    <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.6)', marginBottom: 6 }}>
                      <strong style={{ color: '#f5a623' }}>{triggerLabel(rule.triggerType)}</strong>
                      {rule.triggerType === 'skill_below' && <> — {dimLabel(rule.triggerDimension)}</>}
                      {' '}at <strong style={{ color: '#e84545' }}>{rule.triggerThreshold}{rule.triggerType === 'inactivity' ? ' days' : ' pts'}</strong>
                    </div>
                    <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
                      Assigns practice with <strong style={{ color: '#5e6ad2' }}>{personaLabel(rule.assignmentPersona)}</strong>
                      {rule.assignmentFocus && <> — focus: {rule.assignmentFocus}</>}
                      {' | '}Due in {rule.dueDaysFromNow}d
                      {' | '}<span style={{ color: '#4ade80' }}>{rule.autoAssignmentsCreated}</span> auto-assigned so far
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button style={s.btnGhost} onClick={() => handleToggle(rule)}>{rule.enabled ? 'Pause' : 'Enable'}</button>
                    <button style={s.btnDanger} onClick={() => handleDelete(rule.id)}>Delete</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
