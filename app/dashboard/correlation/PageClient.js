'use client'

import { useState, useEffect } from 'react'
import { useUser } from '@clerk/nextjs'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

function formatCurrency(value) {
  if (value === null || value === undefined) return '—'
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `$${(value / 1_000).toFixed(0)}K`
  return `$${value.toLocaleString()}`
}

function liftColor(lift) {
  if (lift === null || lift === undefined) return 'rgba(255,255,255,0.4)'
  if (lift > 0) return '#4ade80'
  if (lift < 0) return '#e84545'
  return '#f5a623'
}

function liftArrow(lift) {
  if (lift === null || lift === undefined) return ''
  if (lift > 0) return '▲'
  if (lift < 0) return '▼'
  return '—'
}

function insightColor(severity) {
  if (severity === 'positive') return '#5e6ad2'
  if (severity === 'negative' || severity === 'high') return '#e84545'
  if (severity === 'medium') return '#f5a623'
  return 'rgba(255,255,255,0.5)'
}

export default function CorrelationPageClient() {
  const { user, isLoaded } = useUser()
  const router = useRouter()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [range, setRange] = useState(90)

  const isManager = user?.publicMetadata?.role === 'manager'

  useEffect(() => {
    if (!isLoaded) return
    if (!user) { router.push('/sign-in'); return }
    if (!isManager) { router.push('/deck'); return }

    setLoading(true)
    setError('')
    fetch(`/api/analytics/correlation?range=${range}`)
      .then(r => r.json())
      .then(d => {
        if (d.error) setError(d.error)
        else setData(d)
      })
      .catch(() => setError('Failed to load correlation data.'))
      .finally(() => setLoading(false))
  }, [isLoaded, user, isManager, range, router])

  if (!isLoaded || !user) return null

  const navLinks = (
    <div style={{ display: 'flex', gap: 18, justifyContent: 'center', marginBottom: 24, flexWrap: 'wrap' }}>
      <Link href="/dashboard" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>DASHBOARD</Link>
      <Link href="/dashboard/insights" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>INSIGHTS</Link>
      <Link href="/dashboard/revenue" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>REVENUE</Link>
      <Link href="/dashboard/coaching" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>COACHING</Link>
      <Link href="/dashboard/benchmarks" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>BENCHMARKS</Link>
      <span style={{ fontSize: 11, color: '#ffd700', letterSpacing: '0.1em', borderBottom: '1px solid #ffd700' }}>ROI CORRELATION</span>
      <Link href="/dashboard/assignments" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>AUTO ASSIGN</Link>
      <Link href="/dashboard/lms" style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', textDecoration: 'none', letterSpacing: '0.1em' }}>LMS</Link>
      {isManager && <Link href="/dashboard/admin" style={{ fontSize: 11, color: '#e84545', textDecoration: 'none', letterSpacing: '0.1em', fontWeight: 700 }}>ADMIN</Link>}
    </div>
  )

  const rangeSelector = (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginBottom: 28 }}>
      {[30, 60, 90, 180].map(r => (
        <button key={r} onClick={() => setRange(r)} style={{
          background: range === r ? '#5e6ad2' : 'rgba(255,255,255,0.06)',
          color: range === r ? '#0a0a0f' : 'rgba(255,255,255,0.5)',
          border: 'none', borderRadius: 6, padding: '6px 14px', fontSize: 12,
          fontWeight: range === r ? 700 : 500, cursor: 'pointer', letterSpacing: '0.05em'
        }}>
          {r}D
        </button>
      ))}
    </div>
  )

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, sans-serif", padding: '48px 24px' }}>
        <h1 style={{ textAlign: 'center', fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', marginBottom: 8 }}>Practice → Revenue Correlation</h1>
        <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 13, marginBottom: 24 }}>THE MOAT — proving practice moves revenue</p>
        {navLinks}
        {rangeSelector}
        <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.3)', marginTop: 60 }}>Loading correlation data…</p>
      </div>
    )
  }

  if (error) {
    return (
      <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, sans-serif", padding: '48px 24px' }}>
        <h1 style={{ textAlign: 'center', fontSize: 22, fontWeight: 700, marginBottom: 8 }}>Practice → Revenue Correlation</h1>
        {navLinks}
        <p style={{ textAlign: 'center', color: '#e84545', marginTop: 40 }}>{error}</p>
      </div>
    )
  }

  if (!data || !data.roiSummary) {
    return (
      <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, sans-serif", padding: '48px 24px' }}>
        <h1 style={{ textAlign: 'center', fontSize: 22, fontWeight: 700, marginBottom: 8 }}>Practice → Revenue Correlation</h1>
        <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 13, marginBottom: 24 }}>THE MOAT — proving practice moves revenue</p>
        {navLinks}
        {rangeSelector}
        <div style={{ textAlign: 'center', marginTop: 60, color: 'rgba(255,255,255,0.4)' }}>
          <p style={{ fontSize: 40, marginBottom: 12 }}>📊</p>
          <p style={{ fontSize: 15 }}>No correlation data yet</p>
          <p style={{ fontSize: 13, marginTop: 8, maxWidth: 400, margin: '8px auto', lineHeight: 1.6 }}>
            Connect your CRM and tag practice sessions to deals. Once reps practice
            before real calls, the correlation engine shows whether practice moved revenue.
          </p>
        </div>
      </div>
    )
  }

  const roi = data.roiSummary
  const wrc = data.winRateComparison

  const handleExport = () => {
    window.open(`/api/analytics/correlation?range=${range}&format=csv`, '_blank')
  }

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, sans-serif", padding: '48px 24px' }}>
      <h1 style={{ textAlign: 'center', fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', marginBottom: 8 }}>Practice → Revenue Correlation</h1>
      <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 13, marginBottom: 24 }}>THE MOAT — proving practice moves revenue</p>
      {navLinks}
      {rangeSelector}

      {/* Export button */}
      <div style={{ textAlign: 'center', marginBottom: 32 }}>
        <button onClick={handleExport} style={{
          background: 'rgba(255,215,0,0.1)', border: '1px solid rgba(255,215,0,0.3)',
          color: '#ffd700', borderRadius: 8, padding: '8px 20px', fontSize: 12,
          fontWeight: 600, cursor: 'pointer', letterSpacing: '0.05em'
        }}>
          ⬇ EXPORT ROI REPORT (CSV)
        </button>
      </div>

      {/* Hero KPI Cards — the headline numbers */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, maxWidth: 900, margin: '0 auto 32px' }}>
        <KPICard
          label="Win Rate Lift"
          value={roi.winRateLift !== null ? `${roi.winRateLift > 0 ? '+' : ''}${roi.winRateLift}pp` : '—'}
          sub={roi.practicedWinRate !== null ? `${roi.practicedWinRate}% practiced vs ${roi.unpracticedWinRate}% unpracticed` : 'Need CRM data'}
          color={liftColor(roi.winRateLift)}
        />
        <KPICard
          label="Faster Close"
          value={roi.closeTimeDiff !== null ? `${roi.closeTimeDiff > 0 ? '' : '+'}${Math.abs(roi.closeTimeDiff)}d` : '—'}
          sub={roi.avgPracticedClose !== null ? `${roi.avgPracticedClose}d practiced vs ${roi.avgUnpracticedClose}d unpracticed` : 'Need close dates'}
          color={liftColor(roi.closeTimeDiff)}
        />
        <KPICard
          label="Deal Size Lift"
          value={roi.dealSizeLift !== null ? `${roi.dealSizeLift > 0 ? '+' : ''}${roi.dealSizeLift}%` : '—'}
          sub={roi.avgPracticedDealSize !== null ? `${formatCurrency(roi.avgPracticedDealSize)} vs ${formatCurrency(roi.avgUnpracticedDealSize)}` : 'Need deal amounts'}
          color={liftColor(roi.dealSizeLift)}
        />
        <KPICard
          label="Practiced Revenue"
          value={formatCurrency(roi.totalPracticedRevenue)}
          sub={`${roi.totalPracticedDeals} deals tagged · ${roi.dealTaggedSessions} sessions`}
          color="#ffd700"
        />
      </div>

      {/* Insights */}
      {data.insights && data.insights.length > 0 && (
        <div style={{ maxWidth: 900, margin: '0 auto 36px' }}>
          <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.5)', marginBottom: 14, textTransform: 'uppercase' }}>Key Findings</h2>
          <div style={{ display: 'grid', gap: 10 }}>
            {data.insights.map((ins, i) => (
              <div key={i} style={{
                background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '14px 18px',
                borderLeft: `3px solid ${insightColor(ins.severity)}`
              }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: insightColor(ins.severity), marginBottom: 4 }}>
                  {liftArrow(ins.metric)} {ins.title}
                </div>
                <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', lineHeight: 1.5 }}>{ins.detail}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Win Rate Comparison Visual */}
      {wrc && (wrc.practiced.deals > 0 || wrc.unpracticed.deals > 0) && (
        <div style={{ maxWidth: 900, margin: '0 auto 36px' }}>
          <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.5)', marginBottom: 14, textTransform: 'uppercase' }}>Win Rate: Practiced vs Unpracticed</h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <WinRateBar label="Practiced Deals" winRate={wrc.practiced.winRate} deals={wrc.practiced.deals} won={wrc.practiced.won} color="#5e6ad2" />
            <WinRateBar label="Unpracticed Deals" winRate={wrc.unpracticed.winRate} deals={wrc.unpracticed.deals} won={wrc.unpracticed.won} color="rgba(255,255,255,0.25)" />
          </div>
        </div>
      )}

      {/* Score-to-Outcome Correlation */}
      {data.scoreCorrelation && data.scoreCorrelation.some(b => b.totalDeals > 0) && (
        <div style={{ maxWidth: 900, margin: '0 auto 36px' }}>
          <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.5)', marginBottom: 14, textTransform: 'uppercase' }}>Practice Score → Win Rate</h2>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)', marginBottom: 14 }}>Do higher practice scores predict deal wins?</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            {data.scoreCorrelation.map((b, i) => (
              <div key={i} style={{
                background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: 16, textAlign: 'center',
                border: b.totalDeals > 0 ? `1px solid rgba(94,106,210,${Math.min(0.1 + (b.winRate || 0) / 200, 0.5)})` : '1px solid rgba(255,255,255,0.06)'
              }}>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.08em', marginBottom: 8 }}>SCORE {b.bracket}</div>
                <div style={{ fontSize: 28, fontWeight: 800, color: b.winRate !== null ? (b.winRate >= 60 ? '#4ade80' : b.winRate >= 40 ? '#f5a623' : '#e84545') : 'rgba(255,255,255,0.15)' }}>
                  {b.winRate !== null ? `${b.winRate}%` : '—'}
                </div>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginTop: 4 }}>
                  {b.wonDeals}/{b.totalDeals} deals won
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Practice Intensity Impact */}
      {data.practiceIntensity && data.practiceIntensity.some(b => b.totalDeals > 0) && (
        <div style={{ maxWidth: 900, margin: '0 auto 36px' }}>
          <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.5)', marginBottom: 14, textTransform: 'uppercase' }}>Practice Intensity → Win Rate</h2>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)', marginBottom: 14 }}>Does more practice lead to more wins?</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            {data.practiceIntensity.map((b, i) => (
              <div key={i} style={{
                background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: 16, textAlign: 'center',
                border: b.totalDeals > 0 ? `1px solid rgba(255,215,0,${Math.min(0.1 + (b.winRate || 0) / 200, 0.5)})` : '1px solid rgba(255,255,255,0.06)'
              }}>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.08em', marginBottom: 8, textTransform: 'uppercase' }}>{b.bucket}</div>
                <div style={{ fontSize: 28, fontWeight: 800, color: b.winRate !== null ? (b.winRate >= 60 ? '#4ade80' : b.winRate >= 40 ? '#f5a623' : '#e84545') : 'rgba(255,255,255,0.15)' }}>
                  {b.winRate !== null ? `${b.winRate}%` : '—'}
                </div>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', marginTop: 4 }}>
                  {b.wonDeals}/{b.totalDeals} deals won
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Dimension Impact */}
      {data.dimensionImpact && data.dimensionImpact.some(d => d.scoreDiff !== null) && (
        <div style={{ maxWidth: 900, margin: '0 auto 36px' }}>
          <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.5)', marginBottom: 14, textTransform: 'uppercase' }}>Which Skills Predict Wins?</h2>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)', marginBottom: 14 }}>Score gap between won and lost deals, by dimension</p>
          <div style={{ display: 'grid', gap: 8 }}>
            {data.dimensionImpact.map((dim, i) => (
              <div key={i} style={{
                background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '12px 18px',
                display: 'grid', gridTemplateColumns: '140px 1fr 80px 80px 60px', alignItems: 'center', gap: 12
              }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#fff' }}>{dim.label}</div>
                <div style={{ position: 'relative', height: 8, background: 'rgba(255,255,255,0.06)', borderRadius: 4 }}>
                  {dim.avgScoreLostDeals !== null && (
                    <div style={{
                      position: 'absolute', left: 0, top: 0, height: '100%', borderRadius: 4,
                      width: `${dim.avgScoreLostDeals}%`, background: 'rgba(232,69,69,0.4)'
                    }} />
                  )}
                  {dim.avgScoreWonDeals !== null && (
                    <div style={{
                      position: 'absolute', left: 0, top: 0, height: '100%', borderRadius: 4,
                      width: `${dim.avgScoreWonDeals}%`, background: 'rgba(94,106,210,0.5)'
                    }} />
                  )}
                </div>
                <div style={{ fontSize: 11, color: '#5e6ad2', textAlign: 'center' }}>Won: {dim.avgScoreWonDeals ?? '—'}</div>
                <div style={{ fontSize: 11, color: '#e84545', textAlign: 'center' }}>Lost: {dim.avgScoreLostDeals ?? '—'}</div>
                <div style={{
                  fontSize: 12, fontWeight: 700, textAlign: 'center',
                  color: dim.scoreDiff !== null && dim.scoreDiff > 0 ? '#4ade80' : 'rgba(255,255,255,0.3)'
                }}>
                  {dim.scoreDiff !== null ? `+${dim.scoreDiff}` : '—'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CRM notice if not connected */}
      {!data.hasCrm && (
        <div style={{
          maxWidth: 900, margin: '0 auto 36px', background: 'rgba(255,215,0,0.05)',
          border: '1px solid rgba(255,215,0,0.15)', borderRadius: 12, padding: '20px 24px', textAlign: 'center'
        }}>
          <p style={{ fontSize: 14, fontWeight: 600, color: '#ffd700', marginBottom: 8 }}>CRM Not Connected</p>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', lineHeight: 1.6 }}>
            Connect your CRM (HubSpot, Salesforce, or Zoho) to unlock the full correlation engine.
            Without CRM data, only practice-side metrics are available. The real power is comparing
            practiced vs unpracticed deal outcomes.
          </p>
        </div>
      )}
    </div>
  )
}

function KPICard({ label, value, sub, color }) {
  return (
    <div style={{
      background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: '18px 16px',
      textAlign: 'center', border: `1px solid rgba(255,255,255,0.06)`
    }}>
      <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 8 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 800, color, letterSpacing: '-0.02em' }}>{value}</div>
      <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)', marginTop: 6, lineHeight: 1.4 }}>{sub}</div>
    </div>
  )
}

function WinRateBar({ label, winRate, deals, won, color }) {
  return (
    <div style={{
      background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: '20px 18px',
      border: '1px solid rgba(255,255,255,0.06)'
    }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'rgba(255,255,255,0.6)', marginBottom: 12 }}>{label}</div>
      <div style={{ fontSize: 36, fontWeight: 800, color, marginBottom: 8 }}>
        {winRate !== null ? `${winRate}%` : '—'}
      </div>
      <div style={{ height: 8, background: 'rgba(255,255,255,0.06)', borderRadius: 4, marginBottom: 8 }}>
        <div style={{
          height: '100%', borderRadius: 4, background: color,
          width: `${winRate || 0}%`, transition: 'width 0.5s ease'
        }} />
      </div>
      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>
        {won}/{deals} deals won
      </div>
    </div>
  )
}
