'use client'

import { useState, useEffect, useRef } from 'react'
import { useUser } from '@clerk/nextjs'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

function scoreColor(score) {
  if (score >= 70) return '#5e6ad2'
  if (score >= 40) return '#f5a623'
  return '#e84545'
}

function severityColor(sev) {
  if (sev === 'high') return '#e84545'
  if (sev === 'medium') return '#f5a623'
  return '#5e6ad2'
}

function severityIcon(sev) {
  if (sev === 'high') return '▲'
  if (sev === 'medium') return '●'
  return '◆'
}

// Mini sparkline chart drawn on canvas
function Sparkline({ data, width = 200, height = 40, color = '#5e6ad2' }) {
  const canvasRef = useRef(null)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !data || data.length < 2) return
    const ctx = canvas.getContext('2d')
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)

    const min = Math.min(...data) - 5
    const max = Math.max(...data) + 5
    const range = max - min || 1
    const stepX = width / (data.length - 1)
    const pad = 4

    // Area fill
    ctx.beginPath()
    ctx.moveTo(0, height)
    data.forEach((v, i) => {
      const x = i * stepX
      const y = pad + (height - 2 * pad) * (1 - (v - min) / range)
      if (i === 0) ctx.lineTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.lineTo(width, height)
    ctx.closePath()
    ctx.fillStyle = color + '15'
    ctx.fill()

    // Line
    ctx.beginPath()
    data.forEach((v, i) => {
      const x = i * stepX
      const y = pad + (height - 2 * pad) * (1 - (v - min) / range)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.strokeStyle = color
    ctx.lineWidth = 1.5
    ctx.stroke()

    // End dot
    const lastX = (data.length - 1) * stepX
    const lastY = pad + (height - 2 * pad) * (1 - (data[data.length - 1] - min) / range)
    ctx.beginPath()
    ctx.arc(lastX, lastY, 3, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }, [data, width, height, color])

  if (!data || data.length < 2) {
    return <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)' }}>Not enough data</span>
  }

  return <canvas ref={canvasRef} style={{ width, height, display: 'block' }} />
}

// Dimension gap bar
function GapBar({ score, maxScore = 100 }) {
  const pct = Math.max(0, Math.min(100, (score / maxScore) * 100))
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
      <div style={{ flex: 1, height: 6, background: 'rgba(255,255,255,0.06)', borderRadius: 3 }}>
        <div style={{ width: `${pct}%`, height: '100%', background: scoreColor(score), borderRadius: 3, transition: 'width 0.3s ease' }} />
      </div>
      <span style={{ fontSize: 11, color: scoreColor(score), minWidth: 28, textAlign: 'right', fontWeight: 700 }}>{score}</span>
    </div>
  )
}

export default function InsightsPage() {
  const { user, isLoaded } = useUser()
  const router = useRouter()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [range, setRange] = useState(90)

  const orgId = user?.primaryEmailAddress?.emailAddress?.split('@')[1] || null
  const isManager = user?.publicMetadata?.role === 'manager'

  useEffect(() => {
    if (!isLoaded) return
    if (!user) { router.push('/sign-in'); return }
    if (!isManager) { router.push('/dashboard'); return }
    fetchAnalytics()
  }, [isLoaded, user, isManager, range])

  async function fetchAnalytics() {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/analytics?range=${range}`)
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j.error || `HTTP ${res.status}`)
      }
      const json = await res.json()
      setData(json)
    } catch (e) {
      setError(e.message || 'Failed to load analytics.')
    } finally {
      setLoading(false)
    }
  }

  if (!isLoaded || loading) return (
    <div style={{ minHeight: '100vh', background: '#0c0a09', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <p style={{ color: '#5e6ad2', fontFamily: 'monospace', letterSpacing: '0.1em' }}>LOADING INTELLIGENCE...</p>
    </div>
  )

  if (error) return (
    <div style={{ minHeight: '100vh', background: '#0c0a09', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <p style={{ color: '#e84545', fontFamily: 'monospace' }}>{error}</p>
    </div>
  )

  const weekly = data?.trends?.weekly || []
  const reps = data?.repProgressions || []
  const gaps = data?.dimensionGaps || []
  const personas = data?.personaAnalysis || []
  const insights = data?.insights || []

  return (
    <div style={{ minHeight: '100vh', background: '#0c0a09', color: '#fff', fontFamily: 'monospace' }}>

      {/* HEADER */}
      <div style={{ borderBottom: '1px solid rgba(94,106,210,0.15)', padding: '16px 40px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#1c1917' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ color: '#5e6ad2', fontWeight: 900, fontSize: 16, letterSpacing: '0.1em' }}>REPREADY</span>
          <span style={{ color: 'rgba(255,255,255,0.2)' }}>//</span>
          <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: 12, letterSpacing: '0.15em' }}>PERFORMANCE INTELLIGENCE</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.1em' }}>{orgId?.toUpperCase()}</span>
          <Link href="/dashboard" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textDecoration: 'none', letterSpacing: '0.1em' }}>← DASHBOARD</Link>
          <Link href="/dashboard/revenue" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>REVENUE →</Link>
          <Link href="/dashboard/coaching" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>COACHING →</Link>
          <Link href="/dashboard/benchmarks" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>BENCHMARKS →</Link>
          <Link href="/dashboard/correlation" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>CORRELATION →</Link>
          <Link href="/dashboard/assignments" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>AUTO ASSIGN →</Link>
          <Link href="/dashboard/lms" style={{ fontSize: 11, color: '#ffd700', textDecoration: 'none', letterSpacing: '0.1em' }}>LMS →</Link>
          {isManager && <Link href="/dashboard/admin" style={{ fontSize: 11, color: '#e84545', textDecoration: 'none', letterSpacing: '0.1em', fontWeight: 700 }}>ADMIN →</Link>}
          <Link href="/deck" style={{ fontSize: 11, color: '#5e6ad2', textDecoration: 'none', letterSpacing: '0.1em' }}>← BACK TO APP</Link>
        </div>
      </div>

      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '40px' }}>

        {/* TIME RANGE SELECTOR */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
          <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)' }}>
            {data?.totalSessions || 0} SESSIONS · {reps.length} REPS · LAST {range} DAYS
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {[30, 60, 90].map(r => (
              <button
                key={r}
                onClick={() => setRange(r)}
                style={{
                  fontSize: 10, fontFamily: 'monospace', letterSpacing: '0.1em',
                  padding: '4px 12px',
                  border: `1px solid ${range === r ? '#5e6ad2' : 'rgba(255,255,255,0.1)'}`,
                  background: range === r ? 'rgba(94,106,210,0.1)' : 'transparent',
                  color: range === r ? '#5e6ad2' : 'rgba(255,255,255,0.4)',
                  cursor: 'pointer'
                }}
              >
                {r}D
              </button>
            ))}
          </div>
        </div>

        {/* COACHING INSIGHTS */}
        {insights.length > 0 && (
          <div style={{ marginBottom: 24 }}>
            <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 12 }}>COACHING INSIGHTS</div>
            <div style={{ display: 'grid', gap: 8 }}>
              {insights.map((ins, i) => (
                <div key={i} style={{
                  background: '#1c1917',
                  border: `1px solid ${severityColor(ins.severity)}25`,
                  borderLeft: `3px solid ${severityColor(ins.severity)}`,
                  padding: '14px 18px',
                  display: 'flex', alignItems: 'flex-start', gap: 12
                }}>
                  <span style={{ color: severityColor(ins.severity), fontSize: 10, marginTop: 2 }}>{severityIcon(ins.severity)}</span>
                  <div>
                    <div style={{ fontSize: 12, color: '#fff', fontWeight: 700, marginBottom: 4 }}>{ins.title}</div>
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)', lineHeight: 1.5 }}>{ins.detail}</div>
                  </div>
                  <span style={{ marginLeft: 'auto', fontSize: 9, letterSpacing: '0.15em', color: severityColor(ins.severity), opacity: 0.6, flexShrink: 0 }}>
                    {ins.type.toUpperCase().replace('_', ' ')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* WEEKLY SCORE TREND */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
          <div style={{ background: '#1c1917', border: '1px solid rgba(94,106,210,0.15)', padding: 24 }}>
            <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 16 }}>TEAM SCORE TREND</div>
            {weekly.length < 2 ? (
              <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>Need at least 2 weeks of data</p>
            ) : (
              <>
                <Sparkline data={weekly.map(w => w.avgScore)} width={460} height={80} />
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
                  <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)' }}>{weekly[0]?.week}</span>
                  <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)' }}>{weekly[weekly.length - 1]?.week}</span>
                </div>
                <div style={{ display: 'flex', gap: 16, marginTop: 12 }}>
                  <div>
                    <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)' }}>LATEST</div>
                    <div style={{ fontSize: 20, fontWeight: 900, color: scoreColor(weekly[weekly.length - 1]?.avgScore || 0) }}>
                      {weekly[weekly.length - 1]?.avgScore}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)' }}>CHANGE</div>
                    <div style={{ fontSize: 20, fontWeight: 900, color: (weekly[weekly.length - 1]?.avgScore - weekly[0]?.avgScore) >= 0 ? '#5e6ad2' : '#e84545' }}>
                      {(weekly[weekly.length - 1]?.avgScore - weekly[0]?.avgScore) >= 0 ? '+' : ''}
                      {weekly[weekly.length - 1]?.avgScore - weekly[0]?.avgScore}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)' }}>PEAK WEEK</div>
                    <div style={{ fontSize: 20, fontWeight: 900, color: '#ffd700' }}>
                      {Math.max(...weekly.map(w => w.avgScore))}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* PERSONA DIFFICULTY */}
          <div style={{ background: '#1c1917', border: '1px solid rgba(94,106,210,0.15)', padding: 24 }}>
            <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 16 }}>PERSONA DIFFICULTY RANKING</div>
            {personas.length === 0 ? (
              <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>No persona data yet</p>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {personas.map((p, i) => (
                  <div key={p.persona} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span style={{ fontSize: 10, color: i === 0 ? '#e84545' : 'rgba(255,255,255,0.3)', width: 16 }}>{i + 1}.</span>
                    <span style={{ fontSize: 11, color: '#fff', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.persona}
                    </span>
                    <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', flexShrink: 0 }}>{p.sessions} sessions</span>
                    <span style={{ fontSize: 13, fontWeight: 700, color: scoreColor(p.avgScore), minWidth: 32, textAlign: 'right' }}>{p.avgScore}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* DIMENSION GAP ANALYSIS */}
        <div style={{ background: '#1c1917', border: '1px solid rgba(94,106,210,0.15)', padding: 24, marginBottom: 16 }}>
          <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 16 }}>SKILL GAP ANALYSIS — WEAKEST FIRST</div>
          {gaps.length === 0 ? (
            <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>No dimension data yet</p>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              {gaps.map((g, i) => (
                <div key={g.key} style={{ display: 'grid', gridTemplateColumns: '180px 1fr 90px', alignItems: 'center', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {i === 0 && <span style={{ fontSize: 9, color: '#e84545' }}>⚠</span>}
                    <span style={{ fontSize: 11, color: i === 0 ? '#e84545' : '#fff' }}>{g.name}</span>
                  </div>
                  <GapBar score={g.avgScore} />
                  <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.3)' }}>
                    {g.repsBelow60} rep{g.repsBelow60 !== 1 ? 's' : ''} &lt;60
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* REP PROGRESSION TABLE */}
        <div style={{ background: '#1c1917', border: '1px solid rgba(94,106,210,0.15)', padding: 24, marginBottom: 16 }}>
          <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 16 }}>REP PROGRESSION — RANKED BY LATEST SCORE</div>
          {reps.length === 0 ? (
            <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)' }}>No rep data yet</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                    {['REP', 'SESSIONS', 'LATEST', 'CHANGE', 'VELOCITY', 'WEAKEST', 'TREND', 'LAST ACTIVE'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '8px 10px', fontSize: 9, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)', fontWeight: 400 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {reps.map(rep => {
                    const name = rep.email.split('@')[0]
                    const dimName = data?.criteria?.find(c => c.key === rep.weakestDimension)?.name || rep.weakestDimension || '—'
                    return (
                      <tr key={rep.email} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                        <td style={{ padding: '10px', color: '#fff', fontWeight: 700 }}>{name}</td>
                        <td style={{ padding: '10px', color: 'rgba(255,255,255,0.5)' }}>{rep.totalSessions}</td>
                        <td style={{ padding: '10px', fontWeight: 700, color: scoreColor(rep.latestScore) }}>{rep.latestScore}</td>
                        <td style={{ padding: '10px', color: rep.improvementRate >= 0 ? '#5e6ad2' : '#e84545' }}>
                          {rep.improvementRate >= 0 ? '+' : ''}{rep.improvementRate}
                        </td>
                        <td style={{ padding: '10px', color: rep.velocity != null ? (rep.velocity >= 0 ? '#5e6ad2' : '#e84545') : 'rgba(255,255,255,0.2)' }}>
                          {rep.velocity != null ? `${rep.velocity >= 0 ? '+' : ''}${rep.velocity}/5` : '—'}
                        </td>
                        <td style={{ padding: '10px', color: '#f5a623', fontSize: 10 }}>{dimName}</td>
                        <td style={{ padding: '10px' }}>
                          <Sparkline data={rep.rollingAvg} width={100} height={24} color={rep.improvementRate >= 0 ? '#5e6ad2' : '#e84545'} />
                        </td>
                        <td style={{ padding: '10px', color: rep.daysSinceLast >= 14 ? '#e84545' : rep.daysSinceLast >= 7 ? '#f5a623' : 'rgba(255,255,255,0.4)', fontSize: 10 }}>
                          {rep.daysSinceLast === 0 ? 'Today' : `${rep.daysSinceLast}d ago`}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* WEEKLY ACTIVITY TABLE */}
        {weekly.length > 0 && (
          <div style={{ background: '#1c1917', border: '1px solid rgba(94,106,210,0.15)', padding: 24, marginBottom: 16 }}>
            <div style={{ fontSize: 10, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.4)', marginBottom: 16 }}>WEEKLY ACTIVITY LOG</div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                    {['WEEK', 'SESSIONS', 'AVG SCORE', 'ACTIVE REPS'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '8px 10px', fontSize: 9, letterSpacing: '0.15em', color: 'rgba(255,255,255,0.3)', fontWeight: 400 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...weekly].reverse().slice(0, 12).map(w => (
                    <tr key={w.week} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                      <td style={{ padding: '8px 10px', color: 'rgba(255,255,255,0.6)' }}>{w.week}</td>
                      <td style={{ padding: '8px 10px', color: '#fff' }}>{w.sessions}</td>
                      <td style={{ padding: '8px 10px', fontWeight: 700, color: scoreColor(w.avgScore) }}>{w.avgScore}</td>
                      <td style={{ padding: '8px 10px', color: 'rgba(255,255,255,0.5)' }}>{w.activeReps}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* FOOTER */}
        <div style={{ border: '1px solid rgba(94,106,210,0.1)', padding: '12px 16px', fontSize: 11, color: 'rgba(255,255,255,0.3)', lineHeight: 1.6 }}>
          PERFORMANCE INTELLIGENCE · DATA DERIVED FROM PRACTICE SESSIONS · NEVER USED TO TRAIN AI
        </div>

      </div>
    </div>
  )
}
