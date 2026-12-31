'use client'

import { useState, useEffect } from 'react'
import { useUser } from '@clerk/nextjs'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

function scoreColor(score) {
  if (score >= 70) return '#5e6ad2'
  if (score >= 40) return '#f5a623'
  return '#e84545'
}

function statusColor(status) {
  if (status === 'excelling') return '#5e6ad2'
  if (status === 'on_track') return '#4ade80'
  if (status === 'needs_attention') return '#f5a623'
  if (status === 'at_risk') return '#e84545'
  return 'rgba(255,255,255,0.4)'
}

function statusLabel(status) {
  if (status === 'excelling') return 'EXCELLING'
  if (status === 'on_track') return 'ON TRACK'
  if (status === 'needs_attention') return 'NEEDS ATTENTION'
  if (status === 'at_risk') return 'AT RISK'
  return status?.toUpperCase() || '—'
}

function statusIcon(status) {
  if (status === 'excelling') return '★'
  if (status === 'on_track') return '✓'
  if (status === 'needs_attention') return '⚠'
  if (status === 'at_risk') return '✗'
  return '●'
}

function priorityColor(priority) {
  if (priority === 'high') return '#e84545'
  if (priority === 'medium') return '#f5a623'
  if (priority === 'positive') return '#5e6ad2'
  return 'rgba(255,255,255,0.4)'
}

function priorityIcon(priority) {
  if (priority === 'high') return '🔴'
  if (priority === 'medium') return '🟡'
  if (priority === 'positive') return '🟢'
  return '⚪'
}

export default function CoachingPageClient() {
  const { user, isLoaded } = useUser()
  const router = useRouter()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [range, setRange] = useState(90)
  const [expandedRep, setExpandedRep] = useState(null)

  const isManager = user?.publicMetadata?.role === 'manager'
  const orgId = user?.primaryEmailAddress?.emailAddress?.split('@')[1] || null

  useEffect(() => {
    if (!isLoaded) return
    if (!user) { router.push('/sign-in'); return }
    if (!isManager) { router.push('/deck'); return }

    setLoading(true)
    setError('')
    fetch(`/api/analytics/coaching?range=${range}`)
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
        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 14, letterSpacing: '0.15em' }}>LOADING COACHING DATA...</div>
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

  const team = data?.teamSummary
  const scorecards = data?.repScorecards || []
  const hasData = scorecards.length > 0

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, -apple-system, sans-serif" }}>
      {/* Header */}
      <div style={{ background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.06)', padding: '16px 40px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ color: '#5e6ad2', fontWeight: 900, fontSize: 16, letterSpacing: '0.1em' }}>REPREADY</span>
          <span style={{ color: 'rgba(255,255,255,0.2)' }}>//</span>
          <span style={{ color: '#ffd700', fontSize: 12, letterSpacing: '0.15em' }}>COACHING HUB</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>{orgId?.toUpperCase()}</span>
          <Link href="/dashboard" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textDecoration: 'none', letterSpacing: '0.1em' }}>← DASHBOARD</Link>
          <Link href="/dashboard/revenue" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>REVENUE →</Link>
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
            <h1 style={{ fontSize: 28, fontWeight: 800, margin: 0, letterSpacing: '-0.02em' }}>Coaching Hub</h1>
            <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 13, margin: '6px 0 0 0' }}>
              Per-rep coaching scorecards · {data?.totalSessions || 0} sessions · {scorecards.length} rep{scorecards.length !== 1 ? 's' : ''}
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
          <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: 60, textAlign: 'center' }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>🎯</div>
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 12px 0' }}>No practice sessions yet</h2>
            <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 14, maxWidth: 480, margin: '0 auto', lineHeight: 1.6 }}>
              Coaching scorecards appear once your reps complete practice sessions.
              Have reps start role-playing scenarios to see per-rep coaching intelligence here.
            </p>
          </div>
        ) : (
          <>
            {/* Team Summary KPIs */}
            {team && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 16, marginBottom: 32 }}>
                <KpiCard
                  label="Team Avg Score"
                  value={team.teamAvgScore}
                  sub={`${team.teamTotalSessions} total sessions`}
                  color={scoreColor(team.teamAvgScore)}
                />
                <KpiCard
                  label="Total Reps"
                  value={team.totalReps}
                  sub="active in period"
                  color="#5e6ad2"
                />
                <KpiCard
                  label="Needs Attention"
                  value={team.repsNeedingAttention}
                  sub={team.repsNeedingAttention > 0 ? 'reps with coaching actions' : 'all reps on track'}
                  color={team.repsNeedingAttention > 0 ? '#e84545' : '#4ade80'}
                />
                <KpiCard
                  label="Excelling"
                  value={team.repsExcelling}
                  sub="ready for advancement"
                  color={team.repsExcelling > 0 ? '#ffd700' : 'rgba(255,255,255,0.3)'}
                />
                <KpiCard
                  label="Team Weak Spot"
                  value={team.teamWeakestDimension?.name?.replace(/([A-Z])/g, ' $1').trim() || '—'}
                  sub={team.teamWeakestDimension ? `avg ${team.teamWeakestDimension.avgScore}/100` : 'n/a'}
                  color="#f5a623"
                  valueSize={16}
                />
              </div>
            )}

            {/* Rep Scorecards */}
            <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.5)', marginBottom: 16 }}>
              REP SCORECARDS ({scorecards.length})
            </h2>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {scorecards.map(rep => {
                const isExpanded = expandedRep === rep.email
                return (
                  <div key={rep.email} style={{
                    background: 'rgba(255,255,255,0.03)',
                    border: `1px solid ${isExpanded ? 'rgba(94,106,210,0.2)' : 'rgba(255,255,255,0.06)'}`,
                    borderRadius: 10,
                    overflow: 'hidden',
                    borderLeft: `3px solid ${statusColor(rep.coachingStatus)}`
                  }}>
                    {/* Collapsed header */}
                    <div
                      onClick={() => setExpandedRep(isExpanded ? null : rep.email)}
                      style={{
                        padding: '16px 20px',
                        cursor: 'pointer',
                        display: 'grid',
                        gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr 1fr',
                        alignItems: 'center',
                        gap: 12
                      }}
                    >
                      <div>
                        <span style={{ fontWeight: 700, fontSize: 14 }}>{rep.name}</span>
                        <span style={{ color: 'rgba(255,255,255,0.2)', fontSize: 11, marginLeft: 6 }}>
                          @{rep.email.split('@')[1]}
                        </span>
                      </div>
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ color: scoreColor(rep.avgScore), fontWeight: 800, fontSize: 20 }}>{rep.avgScore}</div>
                        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 10, letterSpacing: '0.05em' }}>AVG SCORE</div>
                      </div>
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ fontWeight: 700, fontSize: 14, color: rep.improvementVelocity > 0 ? '#4ade80' : rep.improvementVelocity < 0 ? '#e84545' : 'rgba(255,255,255,0.5)' }}>
                          {rep.improvementVelocity > 0 ? '+' : ''}{rep.improvementVelocity}
                        </div>
                        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 10, letterSpacing: '0.05em' }}>VELOCITY</div>
                      </div>
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{rep.totalSessions}</div>
                        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 10, letterSpacing: '0.05em' }}>SESSIONS</div>
                      </div>
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{rep.sessionsPerWeek}/wk</div>
                        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 10, letterSpacing: '0.05em' }}>FREQUENCY</div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          background: `${statusColor(rep.coachingStatus)}15`,
                          border: `1px solid ${statusColor(rep.coachingStatus)}30`,
                          color: statusColor(rep.coachingStatus),
                          padding: '4px 10px',
                          borderRadius: 20,
                          fontSize: 10,
                          fontWeight: 700,
                          letterSpacing: '0.08em'
                        }}>
                          {statusIcon(rep.coachingStatus)} {statusLabel(rep.coachingStatus)}
                        </span>
                      </div>
                    </div>

                    {/* Expanded detail */}
                    {isExpanded && (
                      <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '20px' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
                          {/* Left: Dimension scores */}
                          <div>
                            <h3 style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', marginBottom: 12 }}>SKILL BREAKDOWN</h3>
                            {rep.dimensionScores.map(dim => (
                              <div key={dim.key} style={{ marginBottom: 10 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                  <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>
                                    {dim.name.replace(/([A-Z])/g, ' $1').trim()}
                                  </span>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: scoreColor(dim.avgScore) }}>
                                      {dim.avgScore}
                                    </span>
                                    {dim.trend !== 0 && (
                                      <span style={{
                                        fontSize: 10,
                                        color: dim.trend > 0 ? '#4ade80' : '#e84545',
                                        fontWeight: 600
                                      }}>
                                        {dim.trend > 0 ? '▲' : '▼'}{Math.abs(dim.trend)}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, height: 6, overflow: 'hidden' }}>
                                  <div style={{
                                    width: `${Math.min(100, dim.avgScore)}%`,
                                    height: '100%',
                                    background: scoreColor(dim.avgScore),
                                    borderRadius: 3,
                                    transition: 'width 0.3s ease'
                                  }} />
                                </div>
                              </div>
                            ))}

                            {/* Grade distribution */}
                            <div style={{ marginTop: 16 }}>
                              <h3 style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', marginBottom: 8 }}>GRADE DISTRIBUTION</h3>
                              <div style={{ display: 'flex', gap: 12 }}>
                                {Object.entries(rep.grades).map(([grade, count]) => (
                                  <div key={grade} style={{ textAlign: 'center' }}>
                                    <div style={{ fontSize: 16, fontWeight: 800, color: count > 0 ? (grade === 'Elite' ? '#ffd700' : grade === 'Strong' ? '#5e6ad2' : grade === 'Qualified' ? '#4ade80' : '#e84545') : 'rgba(255,255,255,0.15)' }}>
                                      {count}
                                    </div>
                                    <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.05em' }}>{grade.toUpperCase()}</div>
                                  </div>
                                ))}
                              </div>
                            </div>

                            {/* Deal readiness */}
                            <div style={{ marginTop: 16 }}>
                              <h3 style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', marginBottom: 8 }}>DEAL PREP</h3>
                              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
                                {rep.dealsPracticed > 0
                                  ? <>{rep.dealsPracticed} deal{rep.dealsPracticed !== 1 ? 's' : ''} with linked practice</>
                                  : <>No deals linked to practice sessions</>
                                }
                              </div>
                            </div>

                            {/* Last practiced */}
                            <div style={{ marginTop: 12, fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>
                              Last practiced: {rep.daysSinceLastPractice === 0 ? 'today' : `${rep.daysSinceLastPractice} day${rep.daysSinceLastPractice !== 1 ? 's' : ''} ago`}
                            </div>
                          </div>

                          {/* Right: Coaching actions */}
                          <div>
                            <h3 style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', marginBottom: 12 }}>
                              COACHING ACTIONS ({rep.coachingActions.length})
                            </h3>
                            {rep.coachingActions.length === 0 ? (
                              <div style={{
                                background: 'rgba(94,106,210,0.05)',
                                border: '1px solid rgba(94,106,210,0.1)',
                                borderRadius: 8,
                                padding: '20px',
                                textAlign: 'center'
                              }}>
                                <div style={{ fontSize: 24, marginBottom: 8 }}>✅</div>
                                <div style={{ fontSize: 13, color: '#5e6ad2', fontWeight: 600 }}>No coaching actions needed</div>
                                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 4 }}>This rep is performing well across all dimensions</div>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {rep.coachingActions.map((action, i) => (
                                  <div key={i} style={{
                                    background: `${priorityColor(action.priority)}08`,
                                    border: `1px solid ${priorityColor(action.priority)}20`,
                                    borderRadius: 8,
                                    padding: '12px 16px'
                                  }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                      <span style={{ fontSize: 12 }}>{priorityIcon(action.priority)}</span>
                                      <span style={{
                                        fontSize: 12,
                                        fontWeight: 700,
                                        color: priorityColor(action.priority)
                                      }}>
                                        {action.title}
                                      </span>
                                      <span style={{
                                        fontSize: 9,
                                        color: 'rgba(255,255,255,0.3)',
                                        background: 'rgba(255,255,255,0.05)',
                                        padding: '2px 6px',
                                        borderRadius: 4,
                                        letterSpacing: '0.05em'
                                      }}>
                                        {action.type.toUpperCase()}
                                      </span>
                                    </div>
                                    <p style={{ color: 'rgba(255,255,255,0.5)', fontSize: 11, margin: 0, lineHeight: 1.5 }}>
                                      {action.detail}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Strongest dimensions */}
                            {rep.strongest?.length > 0 && (
                              <div style={{ marginTop: 16 }}>
                                <h3 style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', marginBottom: 8 }}>STRENGTHS</h3>
                                <div style={{ display: 'flex', gap: 8 }}>
                                  {rep.strongest.map(s => (
                                    <span key={s.key} style={{
                                      background: 'rgba(94,106,210,0.08)',
                                      border: '1px solid rgba(94,106,210,0.15)',
                                      color: '#5e6ad2',
                                      padding: '4px 10px',
                                      borderRadius: 20,
                                      fontSize: 11,
                                      fontWeight: 600
                                    }}>
                                      {s.name.replace(/([A-Z])/g, ' $1').trim()} · {s.avgScore}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Weakest dimensions */}
                            {rep.weakest?.length > 0 && (
                              <div style={{ marginTop: 12 }}>
                                <h3 style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)', marginBottom: 8 }}>FOCUS AREAS</h3>
                                <div style={{ display: 'flex', gap: 8 }}>
                                  {rep.weakest.map(w => (
                                    <span key={w.key} style={{
                                      background: `${scoreColor(w.avgScore)}10`,
                                      border: `1px solid ${scoreColor(w.avgScore)}25`,
                                      color: scoreColor(w.avgScore),
                                      padding: '4px 10px',
                                      borderRadius: 20,
                                      fontSize: 11,
                                      fontWeight: 600
                                    }}>
                                      {w.name.replace(/([A-Z])/g, ' $1').trim()} · {w.avgScore}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function KpiCard({ label, value, sub, color, valueSize = 32 }) {
  return (
    <div style={{
      background: 'rgba(255,255,255,0.03)',
      border: '1px solid rgba(255,255,255,0.06)',
      borderRadius: 10,
      padding: '20px 24px',
      borderTop: `2px solid ${color}`
    }}>
      <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: 11, letterSpacing: '0.1em', marginBottom: 8, fontWeight: 600 }}>{label.toUpperCase()}</div>
      <div style={{ fontSize: valueSize, fontWeight: 800, color, letterSpacing: '-0.02em' }}>{value}</div>
      <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 11, marginTop: 6 }}>{sub}</div>
    </div>
  )
}
