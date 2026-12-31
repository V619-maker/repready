'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { useUser } from '@clerk/nextjs';
import { useConversation, ConversationProvider } from '@elevenlabs/react';

const RICHARD_ID = "agent_8601kmk3maq9f9a9csym74aj7s4e";
const SANDRA_ID = "agent_0301kmsnhr7tf11b62bvd7vsw9qq";
const PRIYA_ID = "agent_5701kzmwc61jfq59zjnvrvb1pxmt";
const RAKESH_ID = "agent_4901m021sybbenebrf04zntdad30";
const TRIAL_TIME_LIMIT = 90;

// Optional generic "Custom Buyer" agent that reads {{scenario_brief}} (Sprint 71). Unset =
// the feature stays hidden and nothing else changes. NEXT_PUBLIC_ so the browser can see it.
const CUSTOM_ID = process.env.NEXT_PUBLIC_CUSTOM_AGENT_ID || '';

const PERSONA_MAP = {
  [RICHARD_ID]: 'richard',
  [SANDRA_ID]: 'sandra',
  [PRIYA_ID]: 'priya',
  [RAKESH_ID]: 'rakesh',
  ...(CUSTOM_ID ? { [CUSTOM_ID]: 'custom' } : {})
};

// Display labels for the live-call transcript speaker tag. Keyed by agent ID
// so it generalizes past the old Richard/Sandra binary — extend this (not an
// if/else) whenever a new persona is added.
const PERSONA_DISPLAY_NAME = {
  [RICHARD_ID]: 'VANCE',
  [SANDRA_ID]: 'CHEN',
  [PRIYA_ID]: 'MALHOTRA',
  [RAKESH_ID]: 'IYER',
  ...(CUSTOM_ID ? { [CUSTOM_ID]: 'BUYER' } : {})
};

function getHostilityLabel(percent) {
  if (percent >= 90) return 'EXTREME';
  if (percent >= 78) return 'HIGH';
  if (percent >= 60) return 'MEDIUM';
  return 'LOW';
}

function getNextHostility(currentPercent, score) {
  if (score >= 70) {
    const next = Math.min(90, currentPercent + 10);
    return next;
  }
  return currentPercent;
}

function getQualificationStatus(hostilityPercent, score) {
  if (hostilityPercent >= 90 && score >= 70) return 'Elite';
  if (hostilityPercent >= 78 && score >= 70) return 'Qualified';
  if (hostilityPercent >= 60 && score >= 70) return 'Developing';
  if (score >= 70) return 'Getting Started';
  return 'Not Qualified';
}

function RepReadyDashboard() {
  const { user, isLoaded } = useUser();
  const userEmail = user?.primaryEmailAddress?.emailAddress || '';
  const searchParams = useSearchParams();
  const prepMeetingId = searchParams.get('prep') || '';
  const prepMeetingName = searchParams.get('meeting') || '';
  const prepMeetingTime = searchParams.get('meetingTime') || '';
  const prepDealId = searchParams.get('deal') || '';

  const [activeAgent, setActiveAgent] = useState(null);
  const [noSpeechDetected, setNoSpeechDetected] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [timeLeft, setTimeLeft] = useState(TRIAL_TIME_LIMIT);
  const [cutOff, setCutOff] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [creditsDepleted, setCreditsDepleted] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState([]);
  const [currentHostilityPercent, setCurrentHostilityPercent] = useState(40);
  const [qualificationStatus, setQualificationStatus] = useState('');
  const [scoringFailed, setScoringFailed] = useState(false);
  const [sessionSaveFailed, setSessionSaveFailed] = useState(false);
  const [isRetryingSessionSave, setIsRetryingSessionSave] = useState(false);
  const transcriptRef = useRef([]);
  const pendingSessionSaveRef = useRef(null);

  const conversation = useConversation({
    onMessage: (message) => {
      if (message.message) {
        const speaker = message.source === 'user' ? 'Rep' : 'Prospect';
        // Some agent voices occasionally emit leading stage-direction markup
        // (e.g. "<Rakesh Iyer>[Warmly]") as literal text instead of treating
        // it as internal delivery guidance. Strip that before it reaches the
        // transcript, the live UI, or the scoring pipeline.
        const cleanText = message.message
          .replace(/^(?:\s*(?:<[^>]*>|\[[^\]]*\])\s*)+/, '')
          .trim();
        transcriptRef.current.push(`${speaker}: ${cleanText}`);
        setLiveTranscript(prev => [...prev, { speaker, text: cleanText }]);
      }
    }
  });

  const [recentScore, setRecentScore] = useState(0);
  const [bestScores, setBestScores] = useState({
    [RICHARD_ID]: null,
    [SANDRA_ID]: null,
    [PRIYA_ID]: null,
    [RAKESH_ID]: null
  });

  useEffect(() => {
    const savedRichard = localStorage.getItem(`repready_best_${RICHARD_ID}`);
    const savedSandra = localStorage.getItem(`repready_best_${SANDRA_ID}`);
    const savedPriya = localStorage.getItem(`repready_best_${PRIYA_ID}`);
    const savedRakesh = localStorage.getItem(`repready_best_${RAKESH_ID}`);
    setBestScores({
      [RICHARD_ID]: savedRichard ? parseInt(savedRichard) : null,
      [SANDRA_ID]: savedSandra ? parseInt(savedSandra) : null,
      [PRIYA_ID]: savedPriya ? parseInt(savedPriya) : null,
      [RAKESH_ID]: savedRakesh ? parseInt(savedRakesh) : null
    });
  }, []);

  useEffect(() => {
    if (!activeAgent || !userEmail) {
      setCurrentHostilityPercent(40);
      return;
    }
    const persona = PERSONA_MAP[activeAgent];
    fetch(`/api/benchmark?email=${encodeURIComponent(userEmail)}&persona=${persona}`)
      .then(r => r.json())
      .then(data => {
        const level = data.startingHostility || 40;
        setCurrentHostilityPercent(level);
      })
      .catch(() => {
        setCurrentHostilityPercent(40);
      });
  }, [activeAgent, userEmail]);

  useEffect(() => {
    let interval;
    if (conversation.status === 'connected' && timeLeft > 0) {
      interval = setInterval(() => {
        setTimeLeft((prev) => prev - 1);
      }, 1000);
    } else if (timeLeft === 0 && conversation.status === 'connected') {
      setCutOff(true);
      handleEndCall();
    }
    return () => clearInterval(interval);
  }, [conversation.status, timeLeft]);

  // Task 3: 60-second onboarding overlay for first-time users.
  // New state + effect only — appended after all existing hooks, unconditional.
  const [hasZeroSessions, setHasZeroSessions] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  useEffect(() => {
    if (!userEmail) return;
    fetch(`/api/sessions?email=${encodeURIComponent(userEmail)}`)
      .then(r => r.json())
      .then(data => {
        const sessions = Array.isArray(data) ? data : [];
        setHasZeroSessions(sessions.length === 0);
      })
      .catch(() => {
        // Fail open: leave hasZeroSessions false so the overlay never shows
        // if the fetch is slow or errors — normal deck renders as today.
      });
  }, [userEmail]);

  // Plan-tier persona access. planTier is null for every current user until
  // billing sets it, so personaAccess.unlocked defaults to null too, which
  // isLocked() below treats as "nothing is locked" — same fail-open pattern
  // as hasZeroSessions above. Only Starter-tier accounts see any lock state.
  const [personaAccess, setPersonaAccess] = useState(null);

  useEffect(() => {
    fetch('/api/persona-access')
      .then(r => r.json())
      .then(data => setPersonaAccess(data))
      .catch(() => {
        // Fail open: personaAccess stays null, isLocked() treats everything
        // as unlocked, deck behaves exactly as it did before this feature.
      });
  }, []);

  const isLocked = (personaKey) => {
    if (personaKey === 'custom') return false; // company-made scenarios are not part of the starter-tier persona lock
    if (!personaAccess || personaAccess.planTier !== 'starter') return false;
    return !(personaAccess.unlocked || []).includes(personaKey);
  };

  const handleSelectPersona = async (agentId) => {
    const personaKey = PERSONA_MAP[agentId];
    if (!isLocked(personaKey)) {
      setActiveAgent(agentId);
      return;
    }
    try {
      const res = await fetch('/api/persona-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personaId: personaKey })
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "This persona isn't included in your current plan.");
        return;
      }
      setPersonaAccess(data);
      setActiveAgent(agentId);
    } catch (e) {
      alert("Couldn't verify plan access — please try again.");
    }
  };

  // Task 1: DPDP Act consent overlay — per-session consent gate.
  // New state + effect only — appended after all existing hooks.
  const [consentGiven, setConsentGiven] = useState(false);
  const [consentTimestamp, setConsentTimestamp] = useState(null);
  const [consentChecked, setConsentChecked] = useState(false);

  useEffect(() => {
    if (activeAgent) {
      setConsentGiven(false);
      setConsentTimestamp(null);
      setConsentChecked(false);
    }
  }, [activeAgent]);

  // "Quick Drill" (from /coach): /deck?agent=<id>&focus=<skill name>&drill=true
  // opens that persona's call screen directly in drill mode. The rep still
  // presses INITIATE LINK, so consent and credit checks are unchanged.
  // drill=true tells ElevenLabs to push on the specific weakness, and tags
  // the saved session so drills are distinguishable from full simulations.
  const [practiceFocus, setPracticeFocus] = useState(null);
  const [isDrillMode, setIsDrillMode] = useState(false);
  const autoSelectDoneRef = useRef(false);

  // Real-deal rehearsal (HubSpot / Salesforce / Zoho). Only populated when a manager has connected
  // a CRM and switched it on; reps only ever get their own deals from the server.
  const [crmDeals, setCrmDeals] = useState([]);
  const [selectedDealId, setSelectedDealId] = useState('');
  const activeDealRef = useRef(null); // the deal actually used for the call in progress

  useEffect(() => {
    if (!isLoaded || !user) return;
    fetch('/api/crm/deals')
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (j?.enabled && Array.isArray(j.deals)) {
          setCrmDeals(j.deals);
          // Auto-select deal when arriving via a calendar prep link
          if (prepDealId && j.deals.some(d => d.id === prepDealId)) {
            setSelectedDealId(prepDealId);
          }
        }
      })
      .catch(() => {});
  }, [isLoaded, user, prepDealId]);

  // Company-made buyers (Sprint 71). Only fetched when the Custom Buyer agent is configured.
  const [scenarios, setScenarios] = useState([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState('');
  useEffect(() => {
    if (!CUSTOM_ID || !isLoaded || !user) return;
    fetch('/api/scenarios')
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (j && Array.isArray(j.scenarios)) setScenarios(j.scenarios); })
      .catch(() => {});
  }, [isLoaded, user]);

  // Assigned practice: what a manager has asked this rep to do (own status only).
  const [assignments, setAssignments] = useState([]);
  useEffect(() => {
    if (!isLoaded || !user) return;
    fetch('/api/assignments/mine')
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (j && Array.isArray(j.assignments)) setAssignments(j.assignments.filter(a => a.status !== 'done' && a.status !== 'done_late')); })
      .catch(() => {});
  }, [isLoaded, user]);
  const agentForPersona = (persona) => Object.keys(PERSONA_MAP).find(id => PERSONA_MAP[id] === persona);

  // Auto-assignment: AI-recommended next persona based on weakest skill (Sprint 125)
  const [recommendation, setRecommendation] = useState(null);
  useEffect(() => {
    if (!isLoaded || !user) return;
    fetch('/api/recommendation')
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (j?.recommendation) setRecommendation(j.recommendation); })
      .catch(() => {});
  }, [isLoaded, user]);

  useEffect(() => {
    if (autoSelectDoneRef.current || !isLoaded || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const agentParam = params.get('agent');
    if (!agentParam) return;
    autoSelectDoneRef.current = true;
    if (!PERSONA_MAP[agentParam]) return;
    const focusParam = (params.get('focus') || '').slice(0, 60);
    if (focusParam) setPracticeFocus(focusParam);
    if (params.get('drill') === 'true' && focusParam) setIsDrillMode(true);
    handleSelectPersona(agentParam);
    window.history.replaceState(null, '', '/deck');
  }, [isLoaded]);

  const handleStartCall = async () => {
    setIsVerifying(true);
    setCreditsDepleted(false);
    setLiveTranscript([{ speaker: 'System', text: 'INITIALIZING INTERFACE...' }]);

    try {
      const creditCheck = await fetch('/api/deduct-credit', { method: 'POST' });

      if (!creditCheck.ok) {
        // Only a real "no credits left" (403) shows the paywall. A busy or
        // unavailable credit service (409/503/500) must not look like an empty balance.
        if (creditCheck.status === 403) {
          setCreditsDepleted(true);
        } else {
          setLiveTranscript([{ speaker: 'System', text: 'COULD NOT START THE CALL. NO CREDIT WAS USED. PLEASE TRY AGAIN.' }]);
        }
        setIsVerifying(false);
        return;
      }

      setTimeLeft(TRIAL_TIME_LIMIT);
      setCutOff(false);

      const hostilityLabel = getHostilityLabel(currentHostilityPercent);
      const hostilityString = `${hostilityLabel} (${currentHostilityPercent}%)`;

      const dynamicVariables = {
        hostility_level: hostilityString
      };

      if (userEmail && currentHostilityPercent >= 50) {
        const repMemoryController = new AbortController();
        const repMemoryTimeout = setTimeout(() => repMemoryController.abort(), 3000);
        try {
          const persona = PERSONA_MAP[activeAgent];
          const repMemoryResponse = await fetch('/api/rep-memory', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userEmail, persona }),
            signal: repMemoryController.signal
          });

          if (repMemoryResponse.ok) {
            const repMemoryData = await repMemoryResponse.json();
            if (repMemoryData.hasHistory === true && repMemoryData.repHistory) {
              dynamicVariables.rep_history = repMemoryData.repHistory;
            }
          }
        } catch (repMemoryError) {
          console.error("Rep memory fetch failed:", repMemoryError);
        } finally {
          clearTimeout(repMemoryTimeout);
        }
      }

      // Product reference (only when a manager opted in; see /api/product-context).
      // Always passed - a fixed "none" string when off or on any failure - so an
      // agent prompt that mentions {{product_context}} never sees an unset variable.
      dynamicVariables.product_context = 'No product reference provided.';
      if (userEmail) {
        const ctxController = new AbortController();
        const ctxTimeout = setTimeout(() => ctxController.abort(), 3000);
        try {
          const ctxResponse = await fetch('/api/product-context', { signal: ctxController.signal });
          if (ctxResponse.ok) {
            const ctxData = await ctxResponse.json();
            if (ctxData.enabled === true && typeof ctxData.productContext === 'string' && ctxData.productContext) {
              dynamicVariables.product_context = ctxData.productContext;
            }
          }
        } catch (ctxError) {
          console.error("Product context fetch failed:", ctxError);
        } finally {
          clearTimeout(ctxTimeout);
        }
      }

      // Scenario brief for the generic Custom Buyer agent. Always passed (fixed string
      // otherwise) so a prompt mentioning {{scenario_brief}} never sees an unset variable.
      dynamicVariables.scenario_brief = 'No custom scenario.';
      if (userEmail && activeAgent === CUSTOM_ID && CUSTOM_ID && selectedScenarioId) {
        const scController = new AbortController();
        const scTimeout = setTimeout(() => scController.abort(), 4000);
        try {
          const scResponse = await fetch(`/api/scenarios/brief?id=${encodeURIComponent(selectedScenarioId)}`, { signal: scController.signal });
          if (scResponse.ok) {
            const scData = await scResponse.json();
            if (scData.found === true && typeof scData.brief === 'string' && scData.brief) {
              dynamicVariables.scenario_brief = scData.brief;
            }
          }
        } catch (scError) {
          console.error("Scenario fetch failed:", scError);
        } finally {
          clearTimeout(scTimeout);
        }
      }

      // Deal context (only when the rep picked one of their own CRM deals).
      // Always passed - a fixed "none" string otherwise - so a prompt mentioning
      // {{deal_context}} never sees an unset variable.
      dynamicVariables.deal_context = 'No deal selected.';
      activeDealRef.current = null;
      if (userEmail && selectedDealId) {
        const dealController = new AbortController();
        const dealTimeout = setTimeout(() => dealController.abort(), 4000);
        try {
          const dealResponse = await fetch(`/api/crm/deal-context?dealId=${encodeURIComponent(selectedDealId)}`, { signal: dealController.signal });
          if (dealResponse.ok) {
            const dealData = await dealResponse.json();
            if (dealData.enabled === true && typeof dealData.dealContext === 'string' && dealData.dealContext) {
              dynamicVariables.deal_context = dealData.dealContext;
              activeDealRef.current = selectedDealId;
            }
          }
        } catch (dealError) {
          console.error("Deal context fetch failed:", dealError);
        } finally {
          clearTimeout(dealTimeout);
        }
      }

      // Quick Drill focus (from /coach → weakest skill). Always passed so a
      // prompt mentioning {{drill_focus}} never sees an unset variable.
      // When a drill is active the buyer agent should push harder on this
      // specific dimension so the rep gets targeted practice.
      dynamicVariables.drill_focus = 'No drill focus — standard simulation.';
      if (isDrillMode && practiceFocus) {
        dynamicVariables.drill_focus = `DRILL MODE: The rep's weakest skill is "${practiceFocus}". Push hard on this specific area — create situations that test their ${practiceFocus} ability. Be direct and challenging on this dimension.`;
      }

      // Meeting context from calendar prep link (Sprint 94).
      // Always passed so a prompt mentioning {{meeting_context}} sees a stable value.
      dynamicVariables.meeting_context = 'No meeting context.';
      if (prepMeetingId) {
        const parts = [];
        if (prepMeetingName) parts.push(`Meeting: ${prepMeetingName}`);
        if (prepMeetingTime) parts.push(`Scheduled: ${new Date(prepMeetingTime).toLocaleString()}`);
        if (parts.length) dynamicVariables.meeting_context = parts.join('. ') + '.';
      }

      await conversation.startSession({
        agentId: activeAgent,
        connectionType: "webrtc",
        dynamicVariables
      });
    } catch (error) {
      console.error("Failed to start voice connection:", error);
    }
    setIsVerifying(false);
  };

  const handleEndCall = async () => {
    await conversation.endSession();
    handleTerminate();
  };

  const savePracticeSession = async (payload) => {
    const response = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      let detail = '';
      try {
        const errorBody = await response.json();
        detail = errorBody?.error || '';
      } catch (_) {}
      throw new Error(`Session save failed (${response.status})${detail ? `: ${detail}` : ''}`);
    }
    return response.json();
  };

  const handleRetrySessionSave = async () => {
    if (!pendingSessionSaveRef.current || isRetryingSessionSave) return;
    setIsRetryingSessionSave(true);
    try {
      await savePracticeSession(pendingSessionSaveRef.current);
      pendingSessionSaveRef.current = null;
      setSessionSaveFailed(false);
      console.info('[SESSION SAVE] Retry succeeded');
    } catch (retryError) {
      console.error('[SESSION SAVE] Retry failed:', retryError);
      setSessionSaveFailed(true);
    } finally {
      setIsRetryingSessionSave(false);
    }
  };

  const handleTerminate = async () => {
    setIsAnalyzing(true);
    setNoSpeechDetected(false);
    setScoringFailed(false);
    setSessionSaveFailed(false);
    pendingSessionSaveRef.current = null;
    const currentAgent = activeAgent;
    const hostilityAtSession = currentHostilityPercent;
    const minLoadingTime = new Promise(resolve => setTimeout(resolve, 2000));

 let finalScore = 0;
let debriefSaved = false;
      let scoreIsReal = false; // true only when the scorer returned a numeric score (0 is a real score)
let boardroomDimensions = null;
let boardroomGrade = null;
let boardroomProcurementScore = null;
let boardroomEnablementScore = null;
let boardroomScoreResultId = null;

    try {
      const realTranscript = transcriptRef.current.join('\n\n');

      // No rep speech => nothing to evaluate. Do not call the scorer, save a
      // session, or touch the stored debrief/best score (a silent call used to
      // be scored 10 and shown as a "New Personal Best"). The credit was
      // already deducted at call start; that behavior is unchanged.
      const repSpoke = transcriptRef.current.some((line) => /^Rep:\s*\S/.test(line));
      if (!repSpoke) {
        setNoSpeechDetected(true);
        setRecentScore(0);
        setQualificationStatus(null);
        transcriptRef.current = [];
        await minLoadingTime;
        setIsAnalyzing(false);
        setActiveAgent(null);
        setShowAudit(true);
        setConsentGiven(false);
        setConsentChecked(false);
        return;
      }
      const finalTranscript = realTranscript.trim() ? realTranscript : "No words were spoken during the simulation.";
      const persona = PERSONA_MAP[currentAgent];

      // Try boardroom first
      try {
        const boardroomResponse = await fetch('/api/boardroom', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transcript: finalTranscript, persona })
        });

        if (boardroomResponse.ok) {
          const boardroomData = await boardroomResponse.json();
          if (typeof boardroomData.finalScore === 'number') {
  finalScore = boardroomData.finalScore;
  scoreIsReal = true;

  boardroomDimensions = boardroomData.dimensions || null;
  boardroomGrade = boardroomData.grade || null;
  boardroomProcurementScore = boardroomData.procurementScore || null;
  boardroomEnablementScore = boardroomData.enablementScore || null;
  boardroomScoreResultId = boardroomData.scoreResultId || null;

  localStorage.setItem('repready_latest_debrief', JSON.stringify(boardroomData));
  localStorage.setItem('repready_debrief_type', 'boardroom');
  localStorage.setItem('repready_latest_agent', currentAgent);
  localStorage.setItem('repready_latest_transcript', finalTranscript);
  debriefSaved = true;
}
        }
      } catch (boardroomError) {
        console.error("Boardroom failed, trying coach fallback:", boardroomError);
      }

      // Fallback to coach if boardroom failed
      if (!debriefSaved) {
        try {
          const coachResponse = await fetch('/api/coach', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ transcript: finalTranscript })
          });

          if (coachResponse.ok) {
            const coachData = await coachResponse.json();
            const rawMessage = coachData.message || '';
            const cleanJson = rawMessage.replace(/```json|```/g, '').trim();
            const scoreData = JSON.parse(cleanJson);

            finalScore = scoreData.aggregate_score || 0;

            localStorage.setItem('repready_latest_debrief', cleanJson);
            localStorage.setItem('repready_debrief_type', 'coach');
            localStorage.setItem('repready_latest_agent', currentAgent);
            localStorage.setItem('repready_latest_transcript', finalTranscript);
            debriefSaved = true;
          }
        } catch (coachError) {
          console.error("Coach fallback also failed:", coachError);
        }
      }

      if (finalScore > 0 || scoreIsReal) {
        setRecentScore(finalScore);

        const qualification = getQualificationStatus(hostilityAtSession, finalScore);
        setQualificationStatus(qualification);

        const currentBest = bestScores[currentAgent];
        if (!currentBest || finalScore > currentBest) {
          localStorage.setItem(`repready_best_${currentAgent}`, finalScore.toString());
          setBestScores(prev => ({ ...prev, [currentAgent]: finalScore }));
        }

        if (userEmail) {
          const nextHostility = getNextHostility(hostilityAtSession, finalScore);
          const sessionPayload = {
            persona,
            finalScore,
            transcript: finalTranscript,
            mode: 'voice',
            hostilityReached: hostilityAtSession,
            nextHostility,
            qualificationStatus: qualification,
            grade: boardroomGrade,
            procurementScore: boardroomProcurementScore,
            enablementScore: boardroomEnablementScore,
            dimensions: boardroomDimensions,
            ...(boardroomScoreResultId ? { scoreResultId: boardroomScoreResultId } : {}),
            consentGiven,
            consentTimestamp,
            ...(isDrillMode && practiceFocus ? { drillFocus: practiceFocus } : {})
          };
          pendingSessionSaveRef.current = sessionPayload;
          try {
            const savedSession = await savePracticeSession(sessionPayload);
            pendingSessionSaveRef.current = null;
            console.info('[SESSION SAVE] Persisted', {
              path: boardroomScoreResultId ? 'canonical' : 'legacy'
            });
            // Optional CRM note (server checks the manager switch, deal ownership and
            // that it is written only once). Never blocks or affects the save.
            if (activeDealRef.current && savedSession?.id) {
              fetch('/api/crm/log-practice', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ dealId: activeDealRef.current, sessionId: savedSession.id })
              }).catch(() => {});
            }
          } catch (sessionSaveError) {
            console.error('[SESSION SAVE] Persistence failed:', sessionSaveError);
            setSessionSaveFailed(true);
          }
        }
      } else {
        setScoringFailed(true);
      }

      transcriptRef.current = [];
      activeDealRef.current = null;

    } catch (error) {
      console.error("Scoring Error:", error);
      setScoringFailed(true);
    }

    await minLoadingTime;
    setIsAnalyzing(false);
    setActiveAgent(null);
    setShowAudit(true);
    setConsentGiven(false);
    setConsentChecked(false);
  };

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const hostilityLabel = getHostilityLabel(currentHostilityPercent);

  return (
    <div className="w-full min-h-screen bg-[#050505] text-zinc-300 font-mono p-10 relative">
      <div className="absolute inset-0 opacity-5 pointer-events-none" style={{ backgroundImage: 'linear-gradient(#818cf8 1px, transparent 1px), linear-gradient(90deg, #818cf8 1px, transparent 1px)', backgroundSize: '40px 40px' }}></div>

      <div className="max-w-5xl mx-auto relative z-10">
        <header className="mb-16 flex items-start justify-between">
          <div>
            <h1 className="text-5xl font-bold text-white uppercase italic tracking-tighter">SCENARIO DECK</h1>
            <p className="text-[#818cf8] text-[10px] uppercase tracking-[0.4em] mt-2">Telemetry Active // Select Target</p>
          </div>
          <div className="flex items-center gap-6">
            <Link href="/dashboard" className="text-[10px] text-zinc-500 hover:text-[#818cf8] uppercase tracking-widest transition-colors mt-2">
              Dashboard →
            </Link>
            <Link href="/my-stats" className="text-[10px] text-zinc-500 hover:text-[#818cf8] uppercase tracking-widest transition-colors mt-2">
              My Stats →
            </Link>
            <Link href="/real-calls" className="text-[10px] text-zinc-500 hover:text-[#818cf8] uppercase tracking-widest transition-colors mt-2">
              Real Calls →
            </Link>
          </div>
        </header>

        {assignments.length > 0 && (
          <div className="border border-[#F5A623]/30 bg-[#F5A623]/5 p-6 mb-8">
            <p className="text-[#F5A623] text-[10px] uppercase tracking-[0.3em] mb-4">Assigned to you</p>
            <div className="space-y-3">
              {assignments.map(a => {
                const agentId = agentForPersona(a.persona);
                return (
                  <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 border border-white/10 px-4 py-3">
                    <div>
                      <p className="text-white text-xs">{a.title}</p>
                      <p className="text-zinc-500 text-[10px] mt-1">
                        {PERSONA_DISPLAY_NAME[agentId] ? `Buyer: ${PERSONA_DISPLAY_NAME[agentId]}` : a.persona}
                        {a.focus ? ` · Focus: ${a.focus}` : ''}
                        {a.dueDate ? ` · Due ${a.dueDate}` : ''}
                        {a.minScore ? ` · Score at least ${a.minScore}` : ''}
                        {a.status === 'overdue' ? ' · OVERDUE' : ''}
                        {a.status === 'attempted' && a.bestScore != null ? ` · Your best so far: ${a.bestScore}` : ''}
                      </p>
                      {a.note && <p className="text-zinc-400 text-[11px] mt-1">{a.note}</p>}
                    </div>
                    {agentId && (
                      <button
                        onClick={() => { if (a.focus) setPracticeFocus(String(a.focus).slice(0, 60)); handleSelectPersona(agentId); }}
                        className="px-4 py-2 border border-[#F5A623]/50 text-[#F5A623] text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-[#F5A623]/10 transition-all"
                      >
                        Start
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {CUSTOM_ID && scenarios.length > 0 && (
          <div className="border border-[#818cf8]/30 bg-[#818cf8]/5 p-6 mb-8">
            <p className="text-[#818cf8] text-[10px] uppercase tracking-[0.3em] mb-4">Your company&apos;s buyers</p>
            <div className="space-y-3">
              {scenarios.map(sc => (
                <div key={sc.id} className="flex flex-wrap items-center justify-between gap-3 border border-white/10 px-4 py-3">
                  <div>
                    <p className="text-white text-xs">{sc.name}</p>
                    <p className="text-zinc-500 text-[10px] mt-1">{sc.buyerRole}{sc.company ? `, ${sc.company}` : ''} · {sc.personality} · difficulty {sc.difficulty}/5</p>
                  </div>
                  <button
                    onClick={() => { setSelectedScenarioId(sc.id); handleSelectPersona(CUSTOM_ID); }}
                    className="px-4 py-2 border border-[#818cf8]/50 text-[#818cf8] text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-[#818cf8]/10 transition-all"
                  >
                    Start
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Auto-assignment: Recommended Next banner (Sprint 125) */}
        {recommendation && !activeAgent && (
          <div className="border border-[#818cf8]/40 bg-[#818cf8]/5 p-6 mb-8">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-[#818cf8] text-[10px] uppercase tracking-[0.3em] mb-2">Recommended next</p>
                <p className="text-white text-lg font-bold uppercase tracking-tight">
                  {recommendation.persona === 'richard' && 'Richard Vance'}
                  {recommendation.persona === 'sandra' && 'Sandra Chen'}
                  {recommendation.persona === 'priya' && 'Priya Malhotra'}
                  {recommendation.persona === 'rakesh' && 'Rakesh Narayan'}
                </p>
                <p className="text-zinc-400 text-xs mt-1">
                  Your <span className="text-[#818cf8]">{recommendation.weakestDimension.replace(/([A-Z])/g, ' $1').trim()}</span> is
                  weakest at <span className="text-white font-bold">{Math.round(recommendation.weakestScore)}/100</span> — practice here to improve it.
                </p>
              </div>
              <button
                onClick={() => handleSelectPersona(agentForPersona(recommendation.persona))}
                className="px-6 py-3 bg-[#818cf8] text-black text-[10px] font-bold uppercase tracking-[0.3em] hover:bg-[#818cf8]/80 transition-all"
              >
                Start →
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {/* Richard Card */}
          <div className="border border-white/5 bg-[#0a0a0a] hover:border-[#818cf8]/40 transition-all flex flex-col group">
            <div className="p-8 flex gap-6 flex-1">
              <div className="w-24 h-32 shrink-0 border border-white/10 overflow-hidden">
                <Image src="/Richard.png" alt="Richard Vance" width={96} height={128} className="w-full h-full object-cover grayscale group-hover:grayscale-0 transition-all duration-500" />
              </div>
              <div className="flex flex-col justify-center">
                <h2 className="text-2xl font-bold text-white uppercase tracking-tight">Richard Vance</h2>
                <p className="text-[#818cf8] text-[10px] uppercase tracking-widest font-bold mt-1 mb-4">VP Procurement</p>
                <div className="mt-auto">
                  <p className="text-[9px] text-zinc-600 uppercase tracking-widest mb-1">Personal Best</p>
                  {bestScores[RICHARD_ID] ? (
                    <p className="text-xl font-bold text-white">{bestScores[RICHARD_ID]}<span className="text-xs text-zinc-500">/100</span></p>
                  ) : (
                    <p className="text-xs font-bold text-zinc-600 tracking-widest">UNTESTED</p>
                  )}
                </div>
              </div>
            </div>
            <button onClick={() => handleSelectPersona(RICHARD_ID)} className="w-full py-4 border-t border-white/5 text-white text-[10px] font-bold uppercase tracking-[0.3em] hover:bg-white/5 transition-all">
              {isLocked('richard') ? 'LOCKED — UPGRADE TO UNLOCK' : 'START SIMULATION'}
            </button>
          </div>

          {/* Sandra Card */}
          <div className="border border-white/5 bg-[#0a0a0a] hover:border-[#818cf8]/40 transition-all flex flex-col group">
            <div className="p-8 flex gap-6 flex-1">
              <div className="w-24 h-32 shrink-0 border border-white/10 overflow-hidden">
                <Image src="/Sandra.png" alt="Sandra Chen" width={96} height={128} className="w-full h-full object-cover grayscale group-hover:grayscale-0 transition-all duration-500" />
              </div>
              <div className="flex flex-col justify-center">
                <h2 className="text-2xl font-bold text-white uppercase tracking-tight">Sandra Chen</h2>
                <p className="text-[#818cf8] text-[10px] uppercase tracking-widest font-bold mt-1 mb-4">Head of IT</p>
                <div className="mt-auto">
                  <p className="text-[9px] text-zinc-600 uppercase tracking-widest mb-1">Personal Best</p>
                  {bestScores[SANDRA_ID] ? (
                    <p className="text-xl font-bold text-white">{bestScores[SANDRA_ID]}<span className="text-xs text-zinc-500">/100</span></p>
                  ) : (
                    <p className="text-xs font-bold text-zinc-600 tracking-widest">UNTESTED</p>
                  )}
                </div>
              </div>
            </div>
            <button onClick={() => handleSelectPersona(SANDRA_ID)} className="w-full py-4 border-t border-white/5 text-white text-[10px] font-bold uppercase tracking-[0.3em] hover:bg-white/5 transition-all">
              {isLocked('sandra') ? 'LOCKED — UPGRADE TO UNLOCK' : 'START SIMULATION'}
            </button>
          </div>

          {/* Priya Card — NEW persona. Photo asset (/Priya.png) doesn't exist yet;
              falls back to initials if it 404s so the card never shows a broken
              image icon. Role/title is a placeholder pending real persona details. */}
          <div className="border border-white/5 bg-[#0a0a0a] hover:border-[#818cf8]/40 transition-all flex flex-col group">
            <div className="p-8 flex gap-6 flex-1">
              <div className="w-24 h-32 shrink-0 border border-white/10 overflow-hidden flex items-center justify-center bg-white/5">
                <img
                  src="/Priya.png"
                  alt="Priya Malhotra"
                  className="w-full h-full object-cover grayscale group-hover:grayscale-0 transition-all duration-500"
                  onError={(e) => { e.currentTarget.style.display = 'none'; e.currentTarget.nextSibling.style.display = 'flex'; }}
                />
                <span className="hidden w-full h-full items-center justify-center text-2xl font-bold text-zinc-500">PM</span>
              </div>
              <div className="flex flex-col justify-center">
                <h2 className="text-2xl font-bold text-white uppercase tracking-tight">Priya Malhotra</h2>
                <p className="text-[#818cf8] text-[10px] uppercase tracking-widest font-bold mt-1 mb-4">Role — TBD</p>
                <div className="mt-auto">
                  <p className="text-[9px] text-zinc-600 uppercase tracking-widest mb-1">Personal Best</p>
                  {bestScores[PRIYA_ID] ? (
                    <p className="text-xl font-bold text-white">{bestScores[PRIYA_ID]}<span className="text-xs text-zinc-500">/100</span></p>
                  ) : (
                    <p className="text-xs font-bold text-zinc-600 tracking-widest">UNTESTED</p>
                  )}
                </div>
              </div>
            </div>
            <button onClick={() => handleSelectPersona(PRIYA_ID)} className="w-full py-4 border-t border-white/5 text-white text-[10px] font-bold uppercase tracking-[0.3em] hover:bg-white/5 transition-all">
              {isLocked('priya') ? 'LOCKED — UPGRADE TO UNLOCK' : 'START SIMULATION'}
            </button>
          </div>

          {/* Rakesh Card — NEW persona. Same placeholder caveats as Priya's card above. */}
          <div className="border border-white/5 bg-[#0a0a0a] hover:border-[#818cf8]/40 transition-all flex flex-col group">
            <div className="p-8 flex gap-6 flex-1">
              <div className="w-24 h-32 shrink-0 border border-white/10 overflow-hidden flex items-center justify-center bg-white/5">
                <img
                  src="/Rakesh.png"
                  alt="Rakesh Iyer"
                  className="w-full h-full object-cover grayscale group-hover:grayscale-0 transition-all duration-500"
                  onError={(e) => { e.currentTarget.style.display = 'none'; e.currentTarget.nextSibling.style.display = 'flex'; }}
                />
                <span className="hidden w-full h-full items-center justify-center text-2xl font-bold text-zinc-500">RI</span>
              </div>
              <div className="flex flex-col justify-center">
                <h2 className="text-2xl font-bold text-white uppercase tracking-tight">Rakesh Iyer</h2>
                <p className="text-[#818cf8] text-[10px] uppercase tracking-widest font-bold mt-1 mb-4">Role — TBD</p>
                <div className="mt-auto">
                  <p className="text-[9px] text-zinc-600 uppercase tracking-widest mb-1">Personal Best</p>
                  {bestScores[RAKESH_ID] ? (
                    <p className="text-xl font-bold text-white">{bestScores[RAKESH_ID]}<span className="text-xs text-zinc-500">/100</span></p>
                  ) : (
                    <p className="text-xs font-bold text-zinc-600 tracking-widest">UNTESTED</p>
                  )}
                </div>
              </div>
            </div>
            <button onClick={() => handleSelectPersona(RAKESH_ID)} className="w-full py-4 border-t border-white/5 text-white text-[10px] font-bold uppercase tracking-[0.3em] hover:bg-white/5 transition-all">
              {isLocked('rakesh') ? 'LOCKED — UPGRADE TO UNLOCK' : 'START SIMULATION'}
            </button>
          </div>
        </div>
      </div>

      {activeAgent && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 md:p-10 backdrop-blur-xl bg-black/95 font-mono text-indigo-400">

          {creditsDepleted && (
            <div className="absolute inset-0 bg-[#050505]/95 backdrop-blur-md z-50 flex flex-col items-center justify-center p-10 border border-red-500/30">
              <h3 className="text-red-500 text-3xl font-bold uppercase italic tracking-tighter mb-2">CREDITS DEPLETED</h3>
              <p className="text-zinc-400 text-xs tracking-widest text-center mb-8 max-w-md uppercase">
                Upgrade to Pro to unlock unlimited voice simulations.
              </p>
              <div className="flex gap-4">
                <a href="/pricing">
                  <button className="px-8 py-3 bg-red-500 text-white font-bold uppercase tracking-[0.2em] text-[10px] hover:bg-red-400 transition-all">
                    UPGRADE NOW
                  </button>
                </a>
                <button
                  onClick={() => { setCreditsDepleted(false); setActiveAgent(null); setConsentGiven(false); setConsentChecked(false); }}
                  className="px-8 py-3 border border-white/10 text-zinc-400 font-bold uppercase tracking-[0.2em] text-[10px] hover:bg-white/5 hover:text-white transition-all"
                >
                  RETURN TO DECK
                </button>
              </div>
            </div>
          )}

          <div className="w-full max-w-5xl h-[85vh] border border-indigo-500/30 bg-[#020202] flex flex-col shadow-[0_0_50px_rgba(129,140,248,0.1)] relative overflow-hidden">
            <div className="flex justify-between items-center p-4 border-b border-indigo-500/30 bg-indigo-950/20">
              <div className="flex items-center gap-3">
                <div className={`w-3 h-3 rounded-full ${conversation.status === 'connected' ? 'bg-red-500 animate-pulse shadow-[0_0_10px_rgba(239,68,68,0.8)]' : 'bg-indigo-800'}`}></div>
                <span className="text-[11px] uppercase tracking-[0.2em] font-bold">
                  {conversation.status === 'connected' ? 'LIVE CALL // SECURE CONNECTION ESTABLISHED' : 'SYSTEM STANDBY // AWAITING LINK'}
                </span>
              </div>
              <div className="text-[10px] tracking-widest opacity-50 hidden sm:block">ENCRYPTION: AES-256-GCM</div>
            </div>

            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
              <div className="w-full lg:w-[40%] border-b lg:border-b-0 lg:border-r border-indigo-500/30 p-8 flex flex-col bg-indigo-950/5 relative">
                <div className="absolute top-6 right-6 text-indigo-400 font-bold tracking-widest text-sm drop-shadow-[0_0_5px_rgba(129,140,248,0.5)]">
                  {formatTime(timeLeft)}
                </div>

                <div className="flex-1 flex items-center justify-center min-h-[250px] relative mt-4">
                  <div className="w-56 h-56 rounded-full border border-indigo-500/20 relative flex items-center justify-center">
                    <div className="w-40 h-40 rounded-full border border-indigo-500/40 relative">
                      {conversation.status === 'connected' && (
                        <div className="absolute inset-0 rounded-full border-t-2 border-indigo-400 animate-[spin_4s_linear_infinite] opacity-60"></div>
                      )}
                    </div>
                    <div className="w-20 h-20 rounded-full border border-indigo-500/60 flex items-center justify-center">
                      <div className={`w-3 h-3 rounded-full ${conversation.status === 'connected' ? 'bg-indigo-400 animate-ping' : 'bg-indigo-800'}`}></div>
                    </div>
                    <div className="absolute inset-0 flex items-center justify-center opacity-30 pointer-events-none">
                      <div className="w-full h-[1px] bg-indigo-500"></div>
                      <div className="h-full w-[1px] bg-indigo-500 absolute"></div>
                    </div>
                  </div>
                </div>

                <div className="mb-10">
                  <p className="text-[10px] uppercase tracking-[0.2em] mb-3 opacity-60 font-bold">Voice Analysis</p>
                  <div className="flex gap-[3px] items-end h-8">
                    {[...Array(12)].map((_, i) => (
                      <div key={i} className={`w-2 bg-indigo-400 ${conversation.isSpeaking ? 'animate-pulse' : 'opacity-30'}`} style={{ height: conversation.isSpeaking ? `${Math.max(20, Math.random() * 100)}%` : '20%', animationDelay: `${i * 0.1}s` }}></div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex justify-between items-end mb-2">
                    <p className="text-[10px] uppercase tracking-[0.2em] opacity-60 font-bold">Sentiment Analysis</p>
                    <p className="text-[10px] uppercase tracking-widest text-indigo-400 font-bold">{currentHostilityPercent}% HOSTILE</p>
                  </div>
                  <div className="w-full h-1.5 bg-indigo-950 border border-indigo-500/30 overflow-hidden">
                    <div
                      className="h-full bg-indigo-400 transition-all duration-1000"
                      style={{ width: `${currentHostilityPercent}%` }}
                    ></div>
                  </div>
                  <p className="text-[9px] uppercase tracking-widest opacity-40 mt-1">{hostilityLabel} PRESSURE</p>
                </div>
              </div>

              <div className="flex-1 flex flex-col p-8 bg-[#020202]">
                <div className="flex-1 overflow-y-auto font-mono text-xs md:text-sm space-y-5 mb-6 pr-4">
                  {liveTranscript.length === 0 && conversation.status !== 'connected' && !isVerifying && (
                    <div className="text-indigo-600 opacity-60 uppercase tracking-widest">&gt; AWAITING COMMAND...</div>
                  )}
                  {isVerifying && (
                    <div className="text-indigo-400 animate-pulse uppercase tracking-widest">&gt; VERIFYING SECURITY CLEARANCE...</div>
                  )}
                  {liveTranscript.map((msg, i) => (
                    <div key={i} className={`leading-relaxed ${msg.speaker === 'System' ? 'text-indigo-600' : msg.speaker === 'Prospect' ? 'text-red-400' : 'text-indigo-400'}`}>
                      <span className="font-bold opacity-80 uppercase tracking-widest">
                        [{msg.speaker === 'Prospect' ? (PERSONA_DISPLAY_NAME[activeAgent] || 'PROSPECT') : msg.speaker === 'Rep' ? 'YOU' : 'SYSTEM'}]
                      </span> {msg.text}
                    </div>
                  ))}
                  {conversation.status === 'connected' && !conversation.isSpeaking && (
                    <div className="text-indigo-600 mt-6 leading-relaxed border-l-2 border-indigo-800/50 pl-4 text-xs">
                      <div className="opacity-60 uppercase tracking-widest animate-pulse">&gt; ANALYZING BEST RESPONSE...</div>
                    </div>
                  )}
                  {isAnalyzing && (
                    <div className="text-indigo-400 animate-pulse mt-6 uppercase tracking-widest font-bold">
                      &gt; UPLOADING TELEMETRY LOGS TO COACH...
                    </div>
                  )}
                </div>
                <div className="border-t border-indigo-500/30 pt-4 flex justify-between items-center opacity-40">
                  <span className="text-[10px] tracking-widest">VOICE ACTIVE — SPEAK YOUR RESPONSE</span>
                  <span className="text-[10px] tracking-widest">ESC TO TERMINATE</span>
                </div>
              </div>
            </div>

            {prepMeetingId && conversation.status !== 'connected' && (
              <div className="px-6 py-3 border-t border-indigo-500/30 bg-indigo-950/30">
                <div className="text-[10px] uppercase tracking-[0.2em] text-indigo-400 mb-1">
                  &gt; PRE-MEETING PREP
                </div>
                <div className="text-sm text-zinc-200 font-medium">
                  {prepMeetingName || 'Upcoming Meeting'}
                </div>
                {prepMeetingTime && (
                  <div className="text-xs text-zinc-400 mt-1">
                    {new Date(prepMeetingTime).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                  </div>
                )}
                <p className="text-[11px] text-indigo-500/80 mt-2 normal-case tracking-normal">
                  Practice for this meeting. {selectedDealId ? 'Deal context loaded below.' : 'Select a deal below if one applies.'}
                </p>
              </div>
            )}

            {crmDeals.length > 0 && conversation.status !== 'connected' && (
              <div className="px-6 py-3 border-t border-indigo-500/30 text-[10px] uppercase tracking-[0.2em] text-zinc-400">
                <label className="block mb-2">Rehearse one of your deals (optional)</label>
                <select
                  value={selectedDealId}
                  onChange={(e) => setSelectedDealId(e.target.value)}
                  className="w-full bg-black border border-indigo-500/30 text-zinc-200 text-xs p-2 normal-case tracking-normal"
                >
                  <option value="">No deal: standard practice</option>
                  {crmDeals.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name}{d.amount != null ? ` · ${d.amount.toLocaleString()}` : ''}{d.stage ? ` · ${d.stage}` : ''}
                    </option>
                  ))}
                </select>
                {selectedDealId && (
                  <p className="mt-2 normal-case tracking-normal text-[11px] text-amber-400">
                    This deal's name, value, stage, close date and notes will be sent to our voice provider (ElevenLabs) for this call.
                  </p>
                )}
              </div>
            )}

            {practiceFocus && conversation.status !== 'connected' && (
              <div className={`px-6 py-4 border-t ${isDrillMode ? 'border-amber-400/40 bg-gradient-to-r from-amber-400/10 to-amber-400/5' : 'border-amber-400/30 bg-amber-400/5'}`}>
                <div className="flex items-center gap-2 mb-1">
                  {isDrillMode && <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />}
                  <span className="text-amber-400 text-[10px] font-bold uppercase tracking-[0.2em]">
                    {isDrillMode ? 'Quick Drill Mode' : 'Focus this call'}
                  </span>
                </div>
                <p className="text-amber-400/80 text-[10px] uppercase tracking-[0.15em]">
                  Target skill: {practiceFocus}
                  {isDrillMode && <span className="text-zinc-600 ml-2">· The buyer will push hard on this area</span>}
                </p>
              </div>
            )}

            <div className="flex justify-between items-center p-6 border-t border-indigo-500/30 bg-indigo-950/10">
              <div className="flex gap-4">
                {conversation.status !== 'connected' ? (
                  <button
                    onClick={handleStartCall}
                    disabled={isVerifying || isAnalyzing}
                    className="px-8 py-3 bg-indigo-400/10 border border-indigo-400 text-indigo-400 text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-indigo-400 hover:text-black transition-all disabled:opacity-50"
                  >
                    {isVerifying ? 'VERIFYING...' : 'INITIATE LINK'}
                  </button>
                ) : (
                  <button className="px-6 py-2 border border-indigo-500/30 text-[10px] uppercase tracking-[0.2em] hover:bg-indigo-500/10 transition-colors opacity-50">MUTE COMMS</button>
                )}
              </div>
              {conversation.status === 'connected' ? (
                <button
                  onClick={handleEndCall}
                  className="px-8 py-3 border border-red-500/50 text-red-500 text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-red-500/10 transition-colors"
                >
                  TERMINATE CONNECTION
                </button>
              ) : (
                <button
                  onClick={() => { setActiveAgent(null); setConsentGiven(false); setConsentChecked(false); }}
                  disabled={isAnalyzing}
                  className="px-6 py-3 border border-transparent text-indigo-500/50 text-[10px] uppercase tracking-[0.2em] hover:border-indigo-500/30 hover:bg-indigo-500/10 transition-all disabled:opacity-0"
                >
                  ABORT
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {activeAgent && !consentGiven && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-6 backdrop-blur-2xl bg-black/95 font-mono">
          <div className="w-full max-w-2xl border border-[#818cf8]/30 p-12 bg-[#050505] shadow-[0_0_80px_rgba(129,140,248,0.1)] text-center relative">
            <h2 className="text-3xl font-bold mb-6 uppercase italic tracking-tighter text-white">
              Consent Required
            </h2>
            <p className="text-zinc-400 text-sm leading-relaxed mb-10">
              This session will be recorded and analysed by AI to generate your performance score and coaching feedback. Voice data is processed by ElevenLabs and Google Gemini, and automatically deleted after 90 days (not currently India-resident). Your performance scores are stored in Mumbai, India for as long as your account is active.
            </p>
            <label className="flex items-center justify-center gap-3 mb-10 cursor-pointer text-zinc-300 text-[10px] uppercase tracking-widest">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="w-4 h-4 accent-[#818cf8]"
              />
              I understand and consent to proceed
            </label>
            <button
              onClick={() => {
                setConsentGiven(true);
                setConsentTimestamp(new Date().toISOString());
              }}
              disabled={!consentChecked}
              className="w-full py-4 bg-[#818cf8] text-black font-bold uppercase tracking-[0.2em] text-[10px] hover:bg-white transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {showAudit && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-6 backdrop-blur-2xl bg-black/95 font-mono">
          <div className="w-full max-w-2xl border border-[#818cf8]/30 p-12 bg-[#050505] shadow-[0_0_80px_rgba(129,140,248,0.1)] text-center relative">
            <h2 className={`text-3xl font-bold mb-2 uppercase italic tracking-tighter ${cutOff ? 'text-red-500' : 'text-white'}`}>
              {cutOff ? 'TRIAL TIME EXCEEDED' : 'SIMULATION COMPLETE'}
            </h2>
            <p className="text-zinc-500 text-[9px] mb-10 uppercase tracking-[0.4em]">
              {cutOff ? 'Upgrade to Pro for Unlimited Call Time' : 'Performance Telemetry Generated'}
            </p>
            <div className="bg-[#0a0a0a] border border-white/5 p-8 mb-6">
              <p className="text-zinc-500 text-[10px] uppercase mb-2 tracking-widest">Aggregate Score</p>
              <p className={`text-7xl font-bold italic tracking-tighter ${cutOff ? 'text-red-500' : 'text-[#818cf8]'}`}>
                {recentScore > 0 ? recentScore : '—'}
              </p>
              {noSpeechDetected && (
                <p className="text-amber-400 text-[10px] uppercase tracking-widest mt-4 leading-relaxed">
                  No speech detected, so this call was not scored or saved. Check your microphone and try again.
                </p>
              )}
              {scoringFailed && (
                <p className="text-red-500 text-[9px] uppercase tracking-widest mt-4">Scoring failed — check connection and try again</p>
              )}
              {sessionSaveFailed && (
                <div className="mt-4">
                  <p className="text-amber-400 text-[9px] uppercase tracking-widest">Score generated, but session history was not saved</p>
                  <button
                    onClick={handleRetrySessionSave}
                    disabled={isRetryingSessionSave}
                    className="mt-3 px-4 py-2 border border-amber-400/50 text-amber-400 text-[9px] font-bold uppercase tracking-widest hover:bg-amber-400/10 disabled:opacity-50"
                  >
                    {isRetryingSessionSave ? 'RETRYING SAVE...' : 'RETRY SAVE'}
                  </button>
                </div>
              )}
              {!noSpeechDetected && recentScore >= (bestScores[activeAgent] || 0) && recentScore > 0 && !cutOff && (
                <p className="text-green-400 text-[9px] uppercase tracking-widest mt-4 animate-pulse">New Personal Best!</p>
              )}
            </div>
            {qualificationStatus && recentScore > 0 && (
              <div className="mb-6 border border-indigo-500/20 p-4 bg-indigo-950/10">
                <p className="text-zinc-500 text-[9px] uppercase tracking-widest mb-1">Qualification Status</p>
                <p className="text-[#818cf8] text-sm font-bold uppercase tracking-widest">{qualificationStatus}</p>
                <p className="text-zinc-600 text-[9px] uppercase tracking-widest mt-1">{currentHostilityPercent}% Hostility Reached</p>
              </div>
            )}
            <div className="flex gap-4">
              {!noSpeechDetected && (
              <Link href="/coach" className="flex-1">
                <button className={`w-full py-4 font-bold uppercase tracking-[0.2em] text-[10px] transition-all ${cutOff ? 'bg-red-500 text-white hover:bg-red-400' : 'bg-[#818cf8] text-black hover:bg-white'}`}>
                  ANALYZE WITH COACH
                </button>
              </Link>
              )}
              <button
                onClick={() => setShowAudit(false)}
                className="flex-1 py-4 border border-white/10 text-white font-bold uppercase tracking-[0.2em] text-[10px] hover:bg-white/5 transition-all"
              >
                RETURN TO DECK
              </button>
            </div>
          </div>
        </div>
      )}

      {hasZeroSessions && !onboardingDismissed && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-6 backdrop-blur-2xl bg-black/95 font-mono">
          <div className="w-full max-w-2xl border border-[#818cf8]/30 p-12 bg-[#050505] shadow-[0_0_80px_rgba(129,140,248,0.1)] text-center relative">
            <h2 className="text-3xl font-bold mb-6 uppercase italic tracking-tighter text-white">
              First Simulation
            </h2>
            <p className="text-zinc-400 text-sm leading-relaxed mb-10">
              Choose who you want to face first.
            </p>
            <div className="grid grid-cols-2 gap-4">
              <button
                onClick={() => { setOnboardingDismissed(true); handleSelectPersona(RICHARD_ID); }}
                className="py-4 border border-white/10 text-white font-bold uppercase tracking-[0.15em] text-[10px] hover:border-[#818cf8]/40 hover:bg-white/5 transition-all"
              >
                Richard Vance
              </button>
              <button
                onClick={() => { setOnboardingDismissed(true); handleSelectPersona(SANDRA_ID); }}
                className="py-4 border border-white/10 text-white font-bold uppercase tracking-[0.15em] text-[10px] hover:border-[#818cf8]/40 hover:bg-white/5 transition-all"
              >
                Sandra Chen
              </button>
              <button
                onClick={() => { setOnboardingDismissed(true); handleSelectPersona(PRIYA_ID); }}
                className="py-4 border border-white/10 text-white font-bold uppercase tracking-[0.15em] text-[10px] hover:border-[#818cf8]/40 hover:bg-white/5 transition-all"
              >
                Priya Malhotra
              </button>
              <button
                onClick={() => { setOnboardingDismissed(true); handleSelectPersona(RAKESH_ID); }}
                className="py-4 border border-white/10 text-white font-bold uppercase tracking-[0.15em] text-[10px] hover:border-[#818cf8]/40 hover:bg-white/5 transition-all"
              >
                Rakesh Iyer
              </button>
            </div>
            <button
              onClick={() => setOnboardingDismissed(true)}
              className="mt-8 text-zinc-500 text-[9px] uppercase tracking-widest hover:text-white transition-colors"
            >
              Skip — I'll pick from the deck
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function RepReadyHome() {
  return (
    <ConversationProvider>
      <RepReadyDashboard />
    </ConversationProvider>
  );
}
