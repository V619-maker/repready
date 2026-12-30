'use client';

import React, { useState, useEffect } from 'react';
import { marginDefenseLabel } from '@/lib/marginDefense.mjs'
import Link from 'next/link';

// Evidence-grounded coaching (Sprint 51). `text` is the existing, always-
// present summary string; `evidence` is the additive, mechanically-verified
// sibling — null for legacy debriefs (pre-Sprint-51) and for anything that
// failed validation server-side. Same fallback in both cases: render the
// plain string exactly as this page always has.
function CoachingField({ text, evidence, accentClass, betterLabel = 'Try instead:' }) {
  if (!evidence) {
    return <p className="text-sm text-zinc-400 leading-relaxed">{text || "—"}</p>
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-zinc-400 leading-relaxed">{text}</p>
      <blockquote className={`text-xs italic text-zinc-500 border-l-2 ${accentClass} pl-3`}>
        "{evidence.quote}"
      </blockquote>
      <p className="text-xs text-zinc-500 leading-relaxed">{evidence.gap}</p>
      {evidence.betterResponse && (
        <p className="text-xs text-zinc-300 leading-relaxed">
          <span className="text-zinc-500 uppercase tracking-widest text-[9px] mr-2">{betterLabel}</span>
          {evidence.betterResponse}
        </p>
      )}
    </div>
  )
}

function DimensionBar({ label, score }) {
  const color = score >= 70 ? '#818cf8' : score >= 40 ? '#F5A623' : '#E63946'
  return (
    <div className="mb-3">
      <div className="flex justify-between items-center mb-1">
        <span className="text-[10px] uppercase tracking-widest text-zinc-500">{label}</span>
        <span className="text-[10px] font-bold text-white">{score}</span>
      </div>
      <div className="w-full h-1 bg-white/5 overflow-hidden">
        <div
          className="h-full transition-all duration-700"
          style={{ width: `${score}%`, background: color }}
        />
      </div>
    </div>
  )
}

export default function CoachDashboard() {
  const [debrief, setDebrief] = useState(null);
  const [debriefType, setDebriefType] = useState('coach');
  const [transcript, setTranscript] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const savedDebrief = localStorage.getItem('repready_latest_debrief');
    const savedTranscript = localStorage.getItem('repready_latest_transcript');
    const savedType = localStorage.getItem('repready_debrief_type') || 'coach';

    if (savedDebrief) {
      try {
        const parsed = JSON.parse(savedDebrief);
        setDebrief(parsed);
        setDebriefType(savedType);
      } catch (e) {
        console.error("Failed to parse debrief telemetry");
        setDebrief(null);
      }
    } else {
      setDebrief(null);
    }

    if (savedTranscript) {
      setTranscript(savedTranscript);
    } else {
      setTranscript('');
    }

    setIsLoading(false);
  }, [typeof window !== 'undefined' ? window.location.href : '']);

  if (isLoading) {
    return <div className="min-h-screen bg-[#050505] text-[#818cf8] flex items-center justify-center font-mono text-sm tracking-widest animate-pulse uppercase">Retrieving Telemetry...</div>;
  }

  if (!debrief && !transcript) {
    return (
      <div className="min-h-screen bg-[#050505] flex flex-col justify-center items-center font-mono p-10 text-center">
        <h1 className="text-red-500 text-3xl font-bold uppercase italic tracking-tighter mb-4">NO TELEMETRY FOUND</h1>
        <p className="text-zinc-500 text-[10px] uppercase tracking-widest mb-8 max-w-md">The AI Coach requires raw data. Run a simulation in the Scenario Deck to generate a post-action report.</p>
        <Link href="/deck">
          <button className="px-8 py-3 border border-[#818cf8]/50 text-[#818cf8] font-bold uppercase tracking-[0.2em] text-[10px] hover:bg-[#818cf8]/10 transition-all">RETURN TO DECK</button>
        </Link>
      </div>
    );
  }

  const isBoardroom = debriefType === 'boardroom';

  // Weakest scored skill, only when the call had real speech and the agent
  // for this debrief is known. Ties go to the first criterion listed.
  let practiceNext = null;
  const latestAgent = typeof window !== 'undefined' ? localStorage.getItem('repready_latest_agent') : null;
  if (isBoardroom && debrief && debrief.dimensions && latestAgent && transcript && !transcript.startsWith('No words were spoken')) {
    const scored = (debrief.criteria || [])
      .map(c => ({ name: c.name, key: c.key, score: Number(debrief.dimensions[c.key]) }))
      .filter(c => Number.isFinite(c.score));
    if (scored.length > 0) {
      const weakest = scored.reduce((lo, c) => (c.score < lo.score ? c : lo));
      // Generate a drill-specific coaching tip based on the weakest dimension
      const drillTips = {
        discoveryQuality: 'Open with 3 questions before any pitch. Ask about their current process, biggest pain, and what success looks like.',
        objectionHandling: 'When you hear pushback, pause. Acknowledge it ("I hear you"), then ask a follow-up question before responding.',
        priceDefense: 'Anchor on value before price. If they push on cost, trade concessions — never discount without getting something back.',
        smeKnowledge: 'Reference a specific customer win or data point for every claim. Generic pitches lose credibility fast.',
        communication: 'Keep answers under 30 seconds. Pause after each point and ask "Does that make sense?" to check understanding.',
        emotionalResilience: 'When pressure rises, slow your pace. Take a breath before responding to aggressive questions.'
      };
      const drillTip = drillTips[weakest.key] || `Focus on improving your ${weakest.name} — isolate this one skill and practice it deliberately.`;
      practiceNext = {
        ...weakest,
        drillTip,
        href: `/deck?agent=${encodeURIComponent(latestAgent)}&focus=${encodeURIComponent(weakest.name)}&drill=true`
      };
    }
  }

  return (
    <div className="w-full min-h-screen bg-[#050505] text-zinc-300 font-mono p-4 md:p-10 relative">
      <div className="absolute inset-0 opacity-5 pointer-events-none" style={{ backgroundImage: 'linear-gradient(#818cf8 1px, transparent 1px), linear-gradient(90deg, #818cf8 1px, transparent 1px)', backgroundSize: '40px 40px' }}></div>

      <div className="max-w-5xl mx-auto relative z-10">
        <header className="mb-10 flex flex-col md:flex-row md:justify-between md:items-end gap-6 border-b border-white/5 pb-8">
          <div>
            <h1 className="text-4xl md:text-5xl font-bold text-white uppercase italic tracking-tighter">AI COACH</h1>
            <p className="text-[#818cf8] text-[10px] uppercase tracking-[0.4em] mt-2">Post-Action Report // Analysis Complete</p>
          </div>
          <div className="flex items-center gap-6">
            <Link href="/dashboard" className="text-[10px] text-zinc-500 hover:text-[#818cf8] uppercase tracking-widest transition-colors mt-2">
              Dashboard →
            </Link>
            <Link href="/my-stats" className="text-[10px] text-zinc-500 hover:text-[#818cf8] uppercase tracking-widest transition-colors mt-2">
              My Stats →
            </Link>
            <Link href="/deck">
              <button className="px-6 py-3 border border-white/10 text-white text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-white/5 transition-all">
                BACK TO DECK
              </button>
            </Link>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-8">
            {debrief && (
              <>
                {/* Score block */}
                {isBoardroom ? (
                  <div className="bg-[#0a0a0a] border border-white/5 p-8">
                    <div className="flex items-center justify-between mb-6">
                      <div>
                        <p className="text-zinc-500 text-[10px] uppercase mb-1 tracking-widest">Final Score</p>
                        <p className="text-6xl font-bold italic tracking-tighter text-[#818cf8]">
                          {debrief.finalScore || "--"}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-zinc-500 text-[10px] uppercase mb-1 tracking-widest">Grade</p>
                        <p className={`text-6xl font-bold italic tracking-tighter ${
                          debrief.grade === 'A' ? 'text-green-400' :
                          debrief.grade === 'B' ? 'text-[#818cf8]' :
                          debrief.grade === 'C' ? 'text-[#F5A623]' :
                          'text-red-500'
                        }`}>{debrief.grade || "--"}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4 pt-4 border-t border-white/5">
                      <div>
                        <p className="text-zinc-500 text-[10px] uppercase mb-1 tracking-widest">Procurement Score</p>
                        <p className="text-2xl font-bold text-white">{debrief.procurementScore || "--"}<span className="text-xs text-zinc-500">/100</span></p>
                        <p className="text-[9px] text-zinc-600 uppercase tracking-widest mt-1">Margin Defense</p>
                      </div>
                      <div>
                        <p className="text-zinc-500 text-[10px] uppercase mb-1 tracking-widest">Enablement Score</p>
                        <p className="text-2xl font-bold text-white">{debrief.enablementScore || "--"}<span className="text-xs text-zinc-500">/100</span></p>
                        <p className="text-[9px] text-zinc-600 uppercase tracking-widest mt-1">Call Technique</p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="bg-[#0a0a0a] border border-white/5 p-8 flex items-center justify-between">
                    <div>
                      <p className="text-zinc-500 text-[10px] uppercase mb-1 tracking-widest">Aggregate Score</p>
                      <p className="text-6xl font-bold italic tracking-tighter text-[#818cf8]">
                        {debrief.aggregate_score || "--"}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-zinc-500 text-[10px] uppercase mb-1 tracking-widest">Simulation Status</p>
                      <p className="text-white text-sm font-bold tracking-widest uppercase">TERMINATED</p>
                    </div>
                  </div>
                )}

                {/* Executive verdict */}
                {isBoardroom && debrief.verdict && (
                  <div className="border border-white/10 bg-white/5 p-6">
                    <h3 className="text-white text-[10px] font-bold uppercase tracking-[0.2em] mb-2">Executive Verdict</h3>
                    <p className="text-sm text-zinc-300 leading-relaxed italic">"{debrief.verdict}"</p>
                  </div>
                )}

                {/* What you did right / wrong */}
                {isBoardroom ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="border border-green-500/20 bg-green-950/5 p-6">
                      <h3 className="text-green-400 text-[10px] font-bold uppercase tracking-[0.2em] mb-4">What You Did Right</h3>
                      <div className="border-l border-green-500/30 pl-3">
                        <CoachingField text={debrief.whatYouDidRight} evidence={debrief.whatYouDidRightEvidence} accentClass="border-green-500/40" betterLabel="Push it further:" />
                      </div>
                    </div>
                    <div className="border border-red-500/20 bg-red-950/5 p-6">
                      <h3 className="text-red-400 text-[10px] font-bold uppercase tracking-[0.2em] mb-4">What You Did Wrong</h3>
                      <div className="border-l border-red-500/30 pl-3">
                        <CoachingField text={debrief.whatYouDidWrong} evidence={debrief.whatYouDidWrongEvidence} accentClass="border-red-500/40" />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="border border-green-500/20 bg-green-950/5 p-6">
                      <h3 className="text-green-400 text-[10px] font-bold uppercase tracking-[0.2em] mb-4">Strengths</h3>
                      <ul className="space-y-3">
                        {(debrief.strengths || ["Maintained professional tone."]).map((item, i) => (
                          <li key={i} className="text-sm text-zinc-400 leading-relaxed border-l border-green-500/30 pl-3">{item}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="border border-red-500/20 bg-red-950/5 p-6">
                      <h3 className="text-red-400 text-[10px] font-bold uppercase tracking-[0.2em] mb-4">Critical Weaknesses</h3>
                      <ul className="space-y-3">
                        {(debrief.weaknesses || ["Failed to establish firm next steps."]).map((item, i) => (
                          <li key={i} className="text-sm text-zinc-400 leading-relaxed border-l border-red-500/30 pl-3">{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                {/* One thing to fix */}
                <div className="border border-[#818cf8]/20 bg-[#818cf8]/5 p-6">
                  <h3 className="text-[#818cf8] text-[10px] font-bold uppercase tracking-[0.2em] mb-4">
                    {isBoardroom ? 'One Thing To Fix Next' : 'Actionable Advice'}
                  </h3>
                  {isBoardroom ? (
                    <CoachingField text={debrief.oneThingToFixNext} evidence={debrief.oneThingToFixNextEvidence} accentClass="border-[#818cf8]/40" />
                  ) : (
                    <p className="text-sm text-zinc-300 leading-relaxed">
                      {debrief.actionable_advice || "Review the transcript to identify missed buying signals."}
                    </p>
                  )}
                </div>

                {/* Quick Drill: targets the weakest scored skill with a focused practice session */}
                {isBoardroom && practiceNext && (
                  <div className="border border-amber-400/30 bg-gradient-to-r from-amber-400/5 to-amber-400/10 p-6">
                    <div className="flex items-center gap-2 mb-3">
                      <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                      <h3 className="text-amber-400 text-[10px] font-bold uppercase tracking-[0.2em]">Quick Drill</h3>
                      <span className="text-zinc-600 text-[9px] uppercase tracking-widest">· 60-sec focused practice</span>
                    </div>
                    <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                      <div className="flex-1 space-y-3">
                        <p className="text-sm text-zinc-300 leading-relaxed">
                          Your weakest skill: <span className="text-white font-bold">{practiceNext.name}</span>
                          <span className="text-zinc-500 ml-2">({practiceNext.score}/100)</span>
                        </p>
                        <div className="bg-black/30 border border-amber-400/10 p-3 rounded">
                          <p className="text-[10px] text-amber-400/70 uppercase tracking-widest mb-1">Drill focus</p>
                          <p className="text-xs text-zinc-400 leading-relaxed">{practiceNext.drillTip}</p>
                        </div>
                      </div>
                      <Link href={practiceNext.href} className="shrink-0">
                        <button className="px-8 py-4 bg-amber-400 text-black text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-white transition-all whitespace-nowrap">
                          DRILL NOW →
                        </button>
                      </Link>
                    </div>
                  </div>
                )}

                {/* Skill Matrix — dimensions scored on this org's current criteria */}
                {isBoardroom && debrief.dimensions && (
                  <div className="border border-white/5 bg-[#0a0a0a] p-6">
                    <h3 className="text-zinc-500 text-[10px] font-bold uppercase tracking-[0.2em] mb-2">Skill Matrix</h3>
                    {debrief.criteriaSource === 'custom' ? (
                      <p className="text-[10px] text-[#818cf8] mb-6">Scored on your team's custom criteria{debrief.orgIdReceived ? ` (@${debrief.orgIdReceived})` : ''}.</p>
                    ) : debrief.criteriaSource === 'default' ? (
                      <p className="text-[10px] text-amber-400 mb-6">Scored on the default criteria. Custom criteria apply only to people who sign in with the same email domain{debrief.orgIdReceived ? ` (you are @${debrief.orgIdReceived})` : ''} as the manager who saved them.</p>
                    ) : (
                      <div className="mb-4" />
                    )}
                    {(debrief.criteria || []).map(c => (
                      <DimensionBar key={c.key} label={c.name} score={debrief.dimensions[c.key]} />
                    ))}
                  </div>
                )}

                {/* Analyst breakdown */}
                {isBoardroom && debrief.analysts && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="border border-white/5 bg-[#0a0a0a] p-6">
                      <h3 className="text-zinc-500 text-[10px] font-bold uppercase tracking-[0.2em] mb-4">Procurement Analysis</h3>
                      <p className="text-[10px] uppercase tracking-widest text-zinc-600 mb-1">Margin Defense</p>
                      <p className="text-xs text-white font-bold uppercase mb-3">{marginDefenseLabel(debrief.analysts.procurement.marginDefense)}</p>
                      <p className="text-xs text-zinc-500 leading-relaxed">{debrief.analysts.procurement.reasoning}</p>
                    </div>
                    <div className="border border-white/5 bg-[#0a0a0a] p-6">
                      <h3 className="text-zinc-500 text-[10px] font-bold uppercase tracking-[0.2em] mb-4">Enablement Analysis</h3>
                      <p className="text-[10px] uppercase tracking-widest text-zinc-600 mb-1">Call Control</p>
                      <p className="text-xs text-white font-bold uppercase mb-3">{debrief.analysts.enablement.callControl}</p>
                      <p className="text-xs text-zinc-500 leading-relaxed">{debrief.analysts.enablement.reasoning}</p>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Raw Transcript */}
          <div className="bg-[#020202] border border-white/5 p-6 flex flex-col h-[600px]">
            <h3 className="text-zinc-500 text-[10px] font-bold uppercase tracking-[0.2em] mb-6 border-b border-white/5 pb-4">Raw Comm Log</h3>
            <div className="flex-1 overflow-y-auto pr-4 space-y-4 text-xs">
              {transcript ? (
                transcript.split('\n\n').map((block, i) => {
                  const isRep = block.startsWith('Rep:') || block.startsWith('YOU:');
                  return (
                    <div key={i} className={`${isRep ? 'text-[#818cf8]' : 'text-red-400'} opacity-80 leading-relaxed`}>
                      {block}
                    </div>
                  );
                })
              ) : (
                <div className="text-zinc-600 italic">No communication logged.</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
