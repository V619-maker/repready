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

function percentileLabel(p) {
  if (p >= 90) return 'TOP 10%'
  if (p >= 75) return 'TOP 25%'
  if (p >= 50) return 'ABOVE AVG'
  if (p >= 25) return 'BELOW AVG'
  return 'BOTTOM 25%'
}

function percentileColor(p) {
  if (p >= 75) return '#5e6ad2'
  if (p >= 50) return '#4ade80'
  if (p >= 25) return '#f5a623'
  return '#e84545'
}

function velocityArrow(v) {
  if (v > 5) return { symbol: '↑', color: '#4ade80' }
  if (v < -5) return { symbol: '↓', color: '#e84545' }
  return { symbol: '→', color: 'rgba(255,255,255,0.4)' }
}

export default function BenchmarksPageClient() {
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
    fetch(`/api/analytics/benchmarks?range=${range}`)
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
        <div style={{ color: 'rgba(255,255,255,0.3)', fontSize: 14, letterSpacing: '0.15em' }}>LOADING BENCHMARKS...</div>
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

  const team = data?.teamOverall
  const leaderboard = data?.leaderboard || []
  const benchmarks = data?.dimensionBenchmarks || []
  const distribution = data?.distribution || []
  const hasData = leaderboard.length > 0

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', fontFamily: "'Inter', system-ui, -apple-system, sans-serif" }}>
      {/* Header */}
      <div style={{ background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.06)', padding: '16px 40px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ color: '#5e6ad2', fontWeight: 900, fontSize: 16, letterSpacing: '0.1em' }}>REPREADY</span>
          <span style={{ color: 'rgba(255,255,255,0.2)' }}>//</span>
          <span style={{ color: '#ffd700', fontSize: 12, letterSpacing: '0.15em' }}>TEAM BENCHMARKS</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>{orgId?.toUpperCase()}</span>
          <Link href="/dashboard" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textDecoration: 'none', letterSpacing: '0.1em' }}>← DASHBOARD</Link>
          <Link href="/dashboard/coaching" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>COACHING →</Link>
          <Link href="/dashboard/revenue" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>REVENUE →</Link>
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
            <h1 style={{ fontSize: 28, fontWeight: 800, margin: 0, letterSpacing: '-0.02em' }}>
              Team Benchmarks
            </h1>
            <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 13, marginTop: 4 }}>
              Where does your team stand? Percentile rankings, dimension comparisons, and performance distribution.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {[30, 60, 90, 180].map(r => (
              <button key={r} onClick={() => setRange(r)}
                style={{
                  padding: '6px 14px', borderRadius: 6, border: 'none', cursor: 'pointer',
                  fontSize: 11, letterSpacing: '0.1em', fontWeight: 600,
                  background: range === r ? '#5e6ad2' : 'rgba(255,255,255,0.06)',
                  color: range === r ? '#0a0a0f' : 'rgba(255,255,255,0.4)'
                }}>
                {r}D
              </button>
            ))}
          </div>
        </div>

        {!hasData ? (
          <div style={{ textAlign: 'center', padding: '80px 0', color: 'rgba(255,255,255,0.3)' }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>📊</div>
            <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>No benchmark data yet</div>
            <div style={{ fontSize: 13 }}>Your team needs to complete practice sessions to generate benchmarks.</div>
          </div>
        ) : (
          <>
            {/* Team Overview Cards */}
            {team && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 16, marginBottom: 32 }}>
                <StatCard label="TEAM AVG SCORE" value={team.avgScore} color={scoreColor(team.avgScore)} />
                <StatCard label="TOTAL REPS" value={team.totalReps} color="#5e6ad2" />
                <StatCard label="TOTAL SESSIONS" value={team.totalSessions} color="rgba(255,255,255,0.6)" />
                <StatCard label="AVG VELOCITY" value={`${team.avgVelocity >= 0 ? '+' : ''}${team.avgVelocity}`} color={team.avgVelocity >= 0 ? '#4ade80' : '#e84545'} />
                <StatCard label="AVG PRACTICE/WK" value={team.avgSessionsPerWeek} color="#ffd700" />
              </div>
            )}

            {/* Score Distribution */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: 24, marginBottom: 32 }}>
              <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', margin: '0 0 20px 0', color: 'rgba(255,255,255,0.6)' }}>
                SCORE DISTRIBUTION
              </h2>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, height: 120 }}>
                {distribution.map((bucket, i) => {
                  const maxCount = Math.max(...distribution.map(d => d.count), 1)
                  const heightPct = (bucket.count / maxCount) * 100
                  const barColors = ['#e84545', '#f5a623', '#f5a623', '#4ade80', '#5e6ad2']
                  return (
                    <div key={bucket.label} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: barColors[i] }}>{bucket.count}</span>
                      <div style={{
                        width: '100%', maxWidth: 80,
                        height: `${Math.max(heightPct, 4)}%`,
                        background: barColors[i],
                        borderRadius: '4px 4px 0 0',
                        opacity: bucket.count === 0 ? 0.2 : 0.8,
                        transition: 'height 0.3s ease'
                      }} />
                      <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.05em' }}>{bucket.label}</span>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Dimension Benchmarks */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: 24, marginBottom: 32 }}>
              <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', margin: '0 0 20px 0', color: 'rgba(255,255,255,0.6)' }}>
                DIMENSION BENCHMARKS
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
                {benchmarks.filter(b => b.stats).map(dim => (
                  <div key={dim.key} style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.04)', borderRadius: 8, padding: 16 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(255,255,255,0.6)' }}>
                        {dim.name?.toUpperCase() || dim.key.toUpperCase()}
                      </span>
                      <span style={{ fontSize: 20, fontWeight: 800, color: scoreColor(dim.stats.avg) }}>{dim.stats.avg}</span>
                    </div>

                    {/* Box plot visualization */}
                    <div style={{ position: 'relative', height: 32, marginBottom: 12 }}>
                      {/* Background track */}
                      <div style={{ position: 'absolute', top: 12, left: 0, right: 0, height: 8, background: 'rgba(255,255,255,0.06)', borderRadius: 4 }} />
                      {/* IQR box (P25 to P75) */}
                      <div style={{
                        position: 'absolute', top: 8, height: 16, borderRadius: 4,
                        left: `${dim.stats.p25}%`, width: `${Math.max(dim.stats.p75 - dim.stats.p25, 2)}%`,
                        background: 'rgba(94,106,210,0.25)', border: '1px solid rgba(94,106,210,0.4)'
                      }} />
                      {/* Median marker */}
                      <div style={{
                        position: 'absolute', top: 6, width: 3, height: 20, borderRadius: 2,
                        left: `${dim.stats.median}%`, background: '#5e6ad2'
                      }} />
                      {/* Min marker */}
                      <div style={{
                        position: 'absolute', top: 10, width: 2, height: 12,
                        left: `${dim.stats.min}%`, background: '#e84545', opacity: 0.6
                      }} />
                      {/* Max marker */}
                      <div style={{
                        position: 'absolute', top: 10, width: 2, height: 12,
                        left: `${Math.min(dim.stats.max, 99)}%`, background: '#4ade80', opacity: 0.6
                      }} />
                    </div>

                    {/* Stats row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'rgba(255,255,255,0.4)' }}>
                      <span>Min: {dim.stats.min}</span>
                      <span>P25: {dim.stats.p25}</span>
                      <span>Median: {dim.stats.median}</span>
                      <span>P75: {dim.stats.p75}</span>
                      <span>Max: {dim.stats.max}</span>
                    </div>

                    {/* Top/bottom performers */}
                    {dim.topPerformer && dim.bottomPerformer && dim.topPerformer.email !== dim.bottomPerformer.email && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, fontSize: 10 }}>
                        <span style={{ color: '#4ade80' }}>⬆ {dim.topPerformer.email.split('@')[0]} ({dim.topPerformer.score})</span>
                        <span style={{ color: '#e84545' }}>⬇ {dim.bottomPerformer.email.split('@')[0]} ({dim.bottomPerformer.score})</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Team Strongest/Weakest */}
            {team && team.weakestDimension && team.strongestDimension && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 32 }}>
                <div style={{ background: 'rgba(78,222,128,0.06)', border: '1px solid rgba(78,222,128,0.15)', borderRadius: 12, padding: 20 }}>
                  <div style={{ fontSize: 10, color: '#4ade80', letterSpacing: '0.15em', marginBottom: 8 }}>TEAM STRONGEST</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>
                    {(data?.criteria || []).find(c => c.key === team.strongestDimension)?.name || team.strongestDimension}
                  </div>
                  <div style={{ fontSize: 24, fontWeight: 800, color: '#4ade80', marginTop: 4 }}>{team.dimensionAvgs[team.strongestDimension]}</div>
                </div>
                <div style={{ background: 'rgba(232,69,69,0.06)', border: '1px solid rgba(232,69,69,0.15)', borderRadius: 12, padding: 20 }}>
                  <div style={{ fontSize: 10, color: '#e84545', letterSpacing: '0.15em', marginBottom: 8 }}>TEAM WEAKEST</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>
                    {(data?.criteria || []).find(c => c.key === team.weakestDimension)?.name || team.weakestDimension}
                  </div>
                  <div style={{ fontSize: 24, fontWeight: 800, color: '#e84545', marginTop: 4 }}>{team.dimensionAvgs[team.weakestDimension]}</div>
                </div>
              </div>
            )}

            {/* Leaderboard */}
            <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: 24 }}>
              <h2 style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.1em', margin: '0 0 20px 0', color: 'rgba(255,255,255,0.6)' }}>
                LEADERBOARD
              </h2>

              {/* Table header */}
              <div style={{ display: 'grid', gridTemplateColumns: '50px 1fr 80px 80px 80px 100px 80px', gap: 8, padding: '8px 12px', fontSize: 10, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <span>RANK</span>
                <span>REP</span>
                <span style={{ textAlign: 'center' }}>AVG</span>
                <span style={{ textAlign: 'center' }}>BEST</span>
                <span style={{ textAlign: 'center' }}>VELOCITY</span>
                <span style={{ textAlign: 'center' }}>PERCENTILE</span>
                <span style={{ textAlign: 'center' }}>SESSIONS</span>
              </div>

              {leaderboard.map((rep, i) => {
                const vel = velocityArrow(rep.velocity)
                const isExpanded = expandedRep === rep.email
                return (
                  <div key={rep.email}>
                    <div
                      onClick={() => setExpandedRep(isExpanded ? null : rep.email)}
                      style={{
                        display: 'grid', gridTemplateColumns: '50px 1fr 80px 80px 80px 100px 80px', gap: 8,
                        padding: '12px', cursor: 'pointer', borderRadius: 8,
                        background: isExpanded ? 'rgba(94,106,210,0.05)' : 'transparent',
                        borderBottom: '1px solid rgba(255,255,255,0.03)',
                        transition: 'background 0.2s'
                      }}>
                      <span style={{ fontSize: 16, fontWeight: 800, color: i < 3 ? '#ffd700' : 'rgba(255,255,255,0.4)' }}>
                        {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${rep.rank}`}
                      </span>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{rep.email.split('@')[0]}</div>
                        <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)' }}>{rep.sessionsPerWeek}/wk • last: {new Date(rep.lastPracticed).toLocaleDateString()}</div>
                      </div>
                      <div style={{ textAlign: 'center', fontSize: 16, fontWeight: 700, color: scoreColor(rep.avgScore) }}>{rep.avgScore}</div>
                      <div style={{ textAlign: 'center', fontSize: 14, fontWeight: 600, color: scoreColor(rep.bestScore) }}>{rep.bestScore}</div>
                      <div style={{ textAlign: 'center', fontSize: 14, fontWeight: 600, color: vel.color }}>
                        {vel.symbol} {rep.velocity >= 0 ? '+' : ''}{rep.velocity}
                      </div>
                      <div style={{ textAlign: 'center' }}>
                        <span style={{ fontSize: 10, fontWeight: 700, padding: '3px 8px', borderRadius: 10, background: `${percentileColor(rep.overallPercentile)}22`, color: percentileColor(rep.overallPercentile), letterSpacing: '0.05em' }}>
                          {percentileLabel(rep.overallPercentile)}
                        </span>
                      </div>
                      <div style={{ textAlign: 'center', fontSize: 14, color: 'rgba(255,255,255,0.5)' }}>{rep.totalSessions}</div>
                    </div>

                    {/* Expanded: dimension breakdown */}
                    {isExpanded && (
                      <div style={{ padding: '8px 12px 16px 62px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
                        {Object.entries(rep.dimensionAvgs).filter(([, v]) => v != null).map(([key, val]) => {
                          const dimName = (data?.criteria || []).find(c => c.key === key)?.name || key
                          const pct = rep.dimensionPercentiles?.[key]
                          return (
                            <div key={key} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 8, padding: '8px 12px' }}>
                              <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.1em', marginBottom: 4 }}>{dimName.toUpperCase()}</div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontSize: 18, fontWeight: 800, color: scoreColor(val) }}>{val}</span>
                                {pct != null && (
                                  <span style={{ fontSize: 9, fontWeight: 600, color: percentileColor(pct), letterSpacing: '0.05em' }}>
                                    P{pct}
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        })}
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

function StatCard({ label, value, color }) {
  return (
    <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: '16px 20px', textAlign: 'center' }}>
      <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.4)', letterSpacing: '0.15em', marginBottom: 8 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 800, color }}>{value}</div>
    </div>
  )
}
