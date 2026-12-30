'use client'

import { useState, useEffect } from 'react'
import { useUser } from '@clerk/nextjs'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

function formatCurrency(value) {
  if (!value && value !== 0) return '—'
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `$${(value / 1_000).toFixed(0)}K`
  return `$${value.toLocaleString()}`
}

function insightColor(severity) {
  if (severity === 'positive') return '#5e6ad2'
  if (severity === 'negative' || severity === 'high') return '#e84545'
  if (severity === 'medium') return '#f5a623'
  return 'rgba(255,255,255,0.5)'
}

function insightIcon(severity) {
  if (severity === 'positive') return '▲'
  if (severity === 'negative' || severity === 'high') return '▼'
  if (severity === 'medium') return '●'
  return '◆'
}

function scoreColor(score) {
  if (score >= 70) return '#5e6ad2'
  if (score >= 40) return '#f5a623'
  return '#e84545'
}

export default function RevenuePageClient() {
  const { user, isLoaded } = useUser()
  const router = useRouter()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [range, setRange] = useState(90)

  const isManager = user?.publicMetadata?.role === 'manager'
  const orgId = user?.primaryEmailAddress?.emailAddress?.split('@')[1] || null

  useEffect(() => {
    if (!isLoaded) return
    if (!user) { router.push('/sign-in'); return }
    if (!isManager) { router.push('/deck'); return }

    setLoading(true)
    setError('')
    fetch(`/api/analytics/revenue?range=${range}`)
      .then(r => r.json())
      .then(d => {
        if (d.error) throw new Error(d.error)
        setData(d)
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [isLoaded, user, isManager, range, router])

  if (!isLoaded || loading) {
    return (
      <div style={{ minHeight: '100vh', background: '#0a0a0f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 14, letterSpacing: '0.15em' }}>LOADING REVENUE DATA...</div>
      </div>
    )
  }

  if (error) {
    return (
      <div style={{ minHeight: '100vh', background: '#0a0a0f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: '#e84545', fontSize: 14 }}>{error}</div>
      </div>
    )
  }

  const attr = data?.attribution
  const hasData = data && data.dealTaggedSessions > 0

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, -apple-system, sans-serif" }}>
      {/* Header */}
      <div style={{ background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.06)', padding: '16px 40px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ color: '#5e6ad2', fontWeight: 900, fontSize: 16, letterSpacing: '0.1em' }}>REPREADY</span>
          <span style={{ color: 'rgba(255,255,255,0.2)' }}>//</span>
          <span style={{ color: '#ffd700', fontSize: 12, letterSpacing: '0.15em' }}>REVENUE ATTRIBUTION</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>{orgId?.toUpperCase()}</span>
          <Link href="/dashboard" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textDecoration: 'none', letterSpacing: '0.1em' }}>DASHBOARD →</Link>
          <Link href="/dashboard/insights" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textDecoration: 'none', letterSpacing: '0.1em' }}>INSIGHTS →</Link>
          <Link href="/dashboard/coaching" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>COACHING →</Link>
          <Link href="/dashboard/benchmarks" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>BENCHMARKS →</Link>
          <Link href="/dashboard/correlation" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>CORRELATION →</Link>
          <Link href="/dashboard/assignments" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>AUTO ASSIGN →</Link>
          <Link href="/dashboard/lms" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>LMS →</Link>
          {isManager && <Link href="/dashboard/admin" style={{ fontSize: 11, color: '#e84545', textDecoration: 'none', letterSpacing: '0.1em', fontWeight: 700 }}>ADMIN →</Link>}
          <Link href="/deck" style={{ fontSize: 11, color: '#5e6ad2', textDecoration: 'none', letterSpacing: '0.1em' }}>← BACK TO APP</Link>
        </div>
      </div>

      <div style={{ maxWidth: 1200, margin: '0 auto', padding: '40px' }}>
        {/* Title + range selector */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 32 }}>
          <div>
            <h1 style={{ fontSize: 28, fontWeight: 800, margin: 0, letterSpacing: '-0.02em' }}>Revenue Attribution</h1>
            <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 13, margin: '6px 0 0 0' }}>
              Practice-to-deal correlation · {data?.totalSessions || 0} sessions · {data?.uniqueDeals || 0} deals tracked
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {[30, 60, 90, 180].map(r => (
              <button
                key={r}
                onClick={() => setRange(r)}
                style={{
                  background: range === r ? 'rgba(94,106,210,0.15)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${range === r ? '#5e6ad2' : 'rgba(255,255,255,0.08)'}`,
                  color: range === r ? '#5e6ad2' : 'rgba(255,255,255,0.4)',
                  padding: '6px 14px',
                  borderRadius: 6,
                  fontSize: 12,
                  cursor: 'pointer',
                  letterSpacing: '0.05em'
                }}
              >
                {r}d
              </button>
            ))}
          </div>
        </div>

        {!hasData ? (
          /* Empty state */
          <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: 60, textAlign: 'center' }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>📊</div>
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 12px 0' }}>No deal-tagged sessions yet</h2>
            <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 14, maxWidth: 480, margin: '0 auto', lineHeight: 1.6 }}>
              Revenue attribution starts when reps tag practice sessions to CRM deals.
              {!data?.hasCrm && ' Connect a CRM (HubSpot, Salesforce, or Zoho) in workspace settings to get started.'}
              {data?.hasCrm && ' Reps can select a deal before or after each practice session.'}
            </p>
          </div>
        ) : (
          <>
            {/* KPI Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 32 }}>
              <KpiCard
                label="Practiced Win Rate"
                value={attr?.practicedWinRate != null ? `${attr.practicedWinRate}%` : '—'}
                sub={`${attr?.wonDeals || 0}W / ${attr?.lostDeals || 0}L of ${attr?.dealsWithOutcome || 0} closed`}
                color="#5e6ad2"
              />
              <KpiCard
                label="Attributed Revenue"
                value={formatCurrency(attr?.totalPracticedRevenue)}
                sub={`${attr?.wonDeals || 0} won deal${attr?.wonDeals !== 1 ? 's' : ''} with practice`}
                color="#ffd700"
              />
              <KpiCard
                label="Pipeline (Practiced)"
                value={formatCurrency(attr?.pipelinePracticed)}
                sub={`${attr?.openDeals || 0} open deal${attr?.openDeals !== 1 ? 's' : ''}`}
                color="#5e6ad2"
              />
              <KpiCard
                label="Pipeline at Risk"
                value={formatCurrency(attr?.pipelineAtRisk)}
                sub="Open deals with avg score < 60"
                color={attr?.pipelineAtRisk > 0 ? '#e84545' : '#5e6ad2'}
              />
            </div>

            {/* Insights */}
            {data?.insights?.length > 0 && (
              <div style={{ marginBottom: 32 }}>
                <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.5)', marginBottom: 16 }}>REVENUE INSIGHTS</h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340, 1fr))', gap: 12 }}>
                  {data.insights.map((insight, i) => (
                    <div key={i} style={{
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid rgba(255,255,255,0.06)',
                      borderRadius: 10,
                      padding: '16px 20px',
                      borderLeft: `3px solid ${insightColor(insight.severity)}`
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                        <span style={{ color: insightColor(insight.severity), fontSize: 10 }}>{insightIcon(insight.severity)}</span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: insightColor(insight.severity) }}>{insight.title}</span>
                      </div>
                      <p style={{ color: 'rgba(255,255,255,0.5)', fontSize: 12, margin: 0, lineHeight: 1.5 }}>{insight.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Deal Breakdown */}
            {data?.dealBreakdown?.length > 0 && (
              <div style={{ marginBottom: 32 }}>
                <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.5)', marginBottom: 16 }}>
                  DEAL BREAKDOWN ({data.dealBreakdown.length})
                </h2>
                <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        <th style={thStyle}>Deal</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Sessions</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Avg Score</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Best</th>
                        <th style={{ ...thStyle, textAlign: 'right' }}>Amount</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Stage</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.dealBreakdown.map((deal, i) => (
                        <tr key={deal.dealId} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                          <td style={tdStyle}>
                            <div style={{ fontWeight: 600 }}>{deal.dealName}</div>
                            <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 11 }}>
                              {deal.reps.map(r => r.split('@')[0]).join(', ')}
                            </div>
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'center' }}>{deal.practiceCount}</td>
                          <td style={{ ...tdStyle, textAlign: 'center', color: scoreColor(deal.avgScore), fontWeight: 700 }}>
                            {deal.avgScore}
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'center', color: scoreColor(deal.bestScore) }}>
                            {deal.bestScore}
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600 }}>
                            {deal.amount ? formatCurrency(deal.amount) : '—'}
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'center', color: 'rgba(255,255,255,0.5)', fontSize: 11 }}>
                            {deal.stage || '—'}
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {deal.won && <span style={{ color: '#5e6ad2', fontWeight: 700, fontSize: 11, letterSpacing: '0.08em' }}>WON</span>}
                            {deal.lost && <span style={{ color: '#e84545', fontWeight: 700, fontSize: 11, letterSpacing: '0.08em' }}>LOST</span>}
                            {deal.open && <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: 11, letterSpacing: '0.08em' }}>OPEN</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Rep Attribution */}
            {data?.repAttribution?.length > 0 && (
              <div style={{ marginBottom: 32 }}>
                <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.5)', marginBottom: 16 }}>
                  REP ATTRIBUTION
                </h2>
                <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        <th style={thStyle}>Rep</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Deals Practiced</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Practice Sessions</th>
                        <th style={{ ...thStyle, textAlign: 'center' }}>Deals Won</th>
                        <th style={{ ...thStyle, textAlign: 'right' }}>Attributed Revenue</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.repAttribution.map((rep, i) => (
                        <tr key={rep.email} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                          <td style={tdStyle}>
                            <span style={{ fontWeight: 600 }}>{rep.email.split('@')[0]}</span>
                            <span style={{ color: 'rgba(255,255,255,0.2)', fontSize: 11, marginLeft: 6 }}>@{rep.email.split('@')[1]}</span>
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'center' }}>{rep.practicedDeals}</td>
                          <td style={{ ...tdStyle, textAlign: 'center' }}>{rep.practiceSessionsTotal}</td>
                          <td style={{ ...tdStyle, textAlign: 'center', color: rep.wonDeals > 0 ? '#5e6ad2' : 'rgba(255,255,255,0.4)', fontWeight: rep.wonDeals > 0 ? 700 : 400 }}>
                            {rep.wonDeals}
                          </td>
                          <td style={{ ...tdStyle, textAlign: 'right', color: rep.attributedRevenue > 0 ? '#ffd700' : 'rgba(255,255,255,0.4)', fontWeight: 700 }}>
                            {rep.attributedRevenue > 0 ? formatCurrency(rep.attributedRevenue) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function KpiCard({ label, value, sub, color }) {
  return (
    <div style={{
      background: 'rgba(255,255,255,0.03)',
      border: '1px solid rgba(255,255,255,0.06)',
      borderRadius: 10,
      padding: '20px 24px',
      borderTop: `2px solid ${color}`
    }}>
      <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: 11, letterSpacing: '0.1em', marginBottom: 8, fontWeight: 600 }}>{label.toUpperCase()}</div>
      <div style={{ fontSize: 32, fontWeight: 800, color, letterSpacing: '-0.02em' }}>{value}</div>
      <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 11, marginTop: 6 }}>{sub}</div>
    </div>
  )
}

const thStyle = {
  padding: '12px 16px',
  textAlign: 'left',
  color: 'rgba(255,255,255,0.4)',
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: '0.08em',
  textTransform: 'uppercase'
}

const tdStyle = {
  padding: '12px 16px',
  color: 'rgba(255,255,255,0.8)'
}
