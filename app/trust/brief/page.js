'use client';

import Link from 'next/link';

const FONT_DISPLAY = "'Newsreader', Georgia, 'Times New Roman', serif";
const FONT_BODY = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const CREAM = '#F7F1E4';
const NAVY = '#1B2A4A';
const INK = '#1D1912';
const STONE = '#726B5C';
const BORDER = 'rgba(27,42,74,0.14)';
const GREEN = '#3D7A4C';
const AMBER = '#B8860B';

export default function TrustBriefPage() {
  return (
    <div style={{ minHeight: '100vh', background: '#fff', fontFamily: FONT_BODY, color: INK }}>
      <style dangerouslySetInnerHTML={{ __html: `
        @import url('https://fonts.googleapis.com/css2?family=Newsreader:ital,wght@0,400;0,500;0,600;0,700;1,500;1,600&display=swap');
        @media print {
          .no-print { display: none !important; }
          body { margin: 0; padding: 0; }
          .brief-container { max-width: 100% !important; padding: 0 !important; }
          .brief-content { border: none !important; border-radius: 0 !important; padding: 20px !important; box-shadow: none !important; }
          .brief-header { padding: 20px 0 !important; border-bottom: 2px solid #1B2A4A !important; }
          section { page-break-inside: avoid; }
          a { color: #1B2A4A !important; text-decoration: none !important; }
          a[href]::after { content: " (" attr(href) ")"; font-size: 10px; color: #726B5C; }
          a[href^="mailto"]::after, a[href^="/"]::after { content: ""; }
        }
        @page { margin: 1in 0.75in; size: A4; }
      `}} />

      {/* Print bar — hidden in print */}
      <div className="no-print" style={{ background: CREAM, borderBottom: `1px solid ${BORDER}`, padding: '12px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Link href="/trust" style={{ fontSize: 13, color: NAVY, textDecoration: 'none' }}>← Back to Trust &amp; Compliance</Link>
        <button
          onClick={() => window.print()}
          style={{
            background: NAVY, color: '#fff', border: 'none', borderRadius: 8,
            padding: '8px 20px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 6,
          }}
        >
          <span style={{ fontSize: 16 }}>⬇</span> Print / Save as PDF
        </button>
      </div>

      <div className="brief-container" style={{ maxWidth: 760, margin: '0 auto', padding: '40px 24px' }}>
        {/* Header */}
        <div className="brief-header" style={{ padding: '0 0 24px', borderBottom: `2px solid ${NAVY}`, marginBottom: 32 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h1 style={{ fontFamily: FONT_DISPLAY, fontSize: 28, fontWeight: 700, color: INK, margin: '0 0 4px' }}>RepReady — Security &amp; Architecture Brief</h1>
              <p style={{ fontSize: 12, color: STONE, margin: 0 }}>For InfoSec and compliance review teams</p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <p style={{ fontSize: 11, color: STONE, margin: '0 0 2px' }}>repready.site</p>
              <p style={{ fontSize: 11, color: STONE, margin: 0 }}>Last updated: December 2026</p>
            </div>
          </div>
        </div>

        <div className="brief-content" style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>

          {/* Architecture */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Architecture Overview</h2>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <tbody>
                {[
                  ['Application', 'Next.js 15 (App Router) on Vercel serverless'],
                  ['Database', 'MongoDB Atlas M0, Mumbai (ap-south-1)'],
                  ['Authentication', 'Clerk (production keys, domain: clerk.repready.site)'],
                  ['Voice AI', 'ElevenLabs conversational agents'],
                  ['Scoring Engine', 'Google Gemini 2.5 Flash (two-call pipeline)'],
                  ['Payments', 'Paddle (PCI-compliant, no card data stored)'],
                ].map(([label, value]) => (
                  <tr key={label}>
                    <td style={{ padding: '6px 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 700, color: INK, width: 160 }}>{label}</td>
                    <td style={{ padding: '6px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Data Flow */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Data Flow</h2>
            <ol style={{ margin: 0, padding: '0 0 0 20px', fontSize: 13, color: STONE, lineHeight: 1.75 }}>
              <li>User authenticates via Clerk (SSO-ready, production instance)</li>
              <li>Voice session starts after DPDP-compliant consent screen</li>
              <li>Audio streams to ElevenLabs; transcript generated in real-time</li>
              <li>Session ends → Gemini scores the transcript (two-call pipeline: analyst scoring + executive review)</li>
              <li>Scores, dimensions, and metadata stored in MongoDB Atlas (Mumbai) with tenant-scoped writes</li>
              <li>Transcript hash bound to score results — scores are independently verifiable</li>
            </ol>
          </section>

          {/* Encryption */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Encryption</h2>
            <ul style={{ margin: 0, padding: '0 0 0 20px', fontSize: 13, color: STONE, lineHeight: 1.75 }}>
              <li><strong style={{ color: INK }}>In transit:</strong> TLS 1.2+ on all connections (browser ↔ server ↔ database ↔ sub-processors)</li>
              <li><strong style={{ color: INK }}>At rest:</strong> MongoDB Atlas AES-256 storage encryption with automatic key management</li>
              <li><strong style={{ color: INK }}>Application-level:</strong> Envelope encryption (AES-256-GCM) with per-tenant data-encryption keys for sensitive fields (CRM tokens, deal context, integration credentials) — <span style={{ color: AMBER, fontWeight: 700 }}>available, opt-in for enterprise tenants</span></li>
            </ul>
          </section>

          {/* Tenant Isolation */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Tenant Isolation</h2>
            <ul style={{ margin: 0, padding: '0 0 0 20px', fontSize: 13, color: STONE, lineHeight: 1.75 }}>
              <li>Every database query is scoped to the authenticated organization ID at the data-access layer</li>
              <li>No cross-tenant data access path exists — isolation is enforced before business logic, not by it</li>
              <li>Rate limiting is per-user and per-endpoint, backed by MongoDB TTL indexes</li>
              <li>API error responses are sanitized — no stack traces, database internals, or sensitive field values are ever returned</li>
            </ul>
          </section>

          {/* Access Control */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Access Control (RBAC)</h2>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '0 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Role</th>
                  <th style={{ textAlign: 'left', padding: '0 0 6px', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Access</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ padding: '8px 12px 8px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 700, color: INK }}>Rep</td>
                  <td style={{ padding: '8px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>Own sessions, scores, and practice data only</td>
                </tr>
                <tr>
                  <td style={{ padding: '8px 12px 8px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 700, color: INK }}>Manager</td>
                  <td style={{ padding: '8px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>Organization-wide sessions, coaching, settings, retention, audit log export</td>
                </tr>
              </tbody>
            </table>
          </section>

          {/* Privacy Controls */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Privacy Controls</h2>
            <ul style={{ margin: 0, padding: '0 0 0 20px', fontSize: 13, color: STONE, lineHeight: 1.75 }}>
              <li><strong style={{ color: INK }}>Score-Only Mode:</strong> Strips transcripts and raw conversation text from all manager-facing API responses; enforced server-side. Scores, skill dimensions, and correlation data remain intact. <span style={{ color: GREEN, fontWeight: 700 }}>Active</span></li>
              <li><strong style={{ color: INK }}>Per-Org Retention:</strong> Independent retention periods for sessions and real calls (30 days–3 years), configured per organization. Default: 365 days. <span style={{ color: GREEN, fontWeight: 700 }}>Active</span></li>
              <li><strong style={{ color: INK }}>Right to Deletion:</strong> API-driven full data purge across all collections (sessions, real calls, score results, assignments, audit log anonymization)</li>
              <li><strong style={{ color: INK }}>Data Export:</strong> Full user data export capability for data portability compliance</li>
            </ul>
          </section>

          {/* Audit Logging */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Audit Logging</h2>
            <ul style={{ margin: 0, padding: '0 0 0 20px', fontSize: 13, color: STONE, lineHeight: 1.75 }}>
              <li>All administrative actions recorded with actor, action, timestamp, and before/after values</li>
              <li>Append-only within each organization scope — no bulk delete path</li>
              <li>Retained for 2 years (compliance standard)</li>
              <li>Exportable in CSV or JSON by organization managers</li>
              <li>Structured logging with automatic redaction of sensitive fields (tokens, secrets, authorization headers)</li>
            </ul>
          </section>

          {/* Retention Summary */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Retention Summary</h2>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '0 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Data Type</th>
                  <th style={{ textAlign: 'left', padding: '0 0 6px', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Default Retention</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['Voice recordings (ElevenLabs)', '90 days (auto-purge)'],
                  ['Sessions & real calls', 'Configurable per org: 30 days–3 years (default 365)'],
                  ['Score results', '365 days'],
                  ['Audit logs', '2 years'],
                  ['Assignments', '180 days'],
                ].map(([type, retention]) => (
                  <tr key={type}>
                    <td style={{ padding: '6px 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 600, color: INK }}>{type}</td>
                    <td style={{ padding: '6px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>{retention}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Sub-processors */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Sub-processors</h2>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '0 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Provider</th>
                  <th style={{ textAlign: 'left', padding: '0 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Purpose</th>
                  <th style={{ textAlign: 'left', padding: '0 0 6px', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Residency Note</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['ElevenLabs', 'Voice AI for practice personas', 'Not India-resident (Enterprise plan required)'],
                  ['MongoDB Atlas', 'Session data storage', 'Mumbai, India (ap-south-1)'],
                  ['Clerk', 'Authentication & user management', 'US-hosted'],
                  ['Google Cloud', 'AI scoring engine (Gemini)', 'Regional routing, no data retention'],
                  ['Vercel', 'Hosting & serverless compute', 'US East (iad1) — Mumbai (bom1) planned'],
                ].map(([name, purpose, residency]) => (
                  <tr key={name}>
                    <td style={{ padding: '6px 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 700, color: INK }}>{name}</td>
                    <td style={{ padding: '6px 12px 6px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>{purpose}</td>
                    <td style={{ padding: '6px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>{residency}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* DPDP Alignment */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>DPDP 2023 Alignment</h2>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '0 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Requirement</th>
                  <th style={{ textAlign: 'left', padding: '0 0 6px', borderBottom: `1px solid ${BORDER}`, fontWeight: 800, color: STONE, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Implementation</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['Consent', 'Per-session consent screen before any data collection; timestamp recorded'],
                  ['Purpose limitation', 'Data collected only for training simulation, scoring, and coaching'],
                  ['Right to deletion', 'API-driven purge across all collections on request'],
                  ['Grievance redressal', 'Designated officer at privacy@repready.site; 30-day response SLA'],
                  ['Data residency', 'MongoDB Atlas in Mumbai (ap-south-1); voice data not yet India-resident'],
                  ['Retention limits', 'Configurable per organization (30 days–3 years)'],
                ].map(([req, impl]) => (
                  <tr key={req}>
                    <td style={{ padding: '6px 12px 6px 0', borderBottom: `1px solid ${BORDER}`, fontWeight: 700, color: INK }}>{req}</td>
                    <td style={{ padding: '6px 0', borderBottom: `1px solid ${BORDER}`, color: STONE }}>{impl}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Contact */}
          <section>
            <h2 style={{ fontFamily: FONT_DISPLAY, fontSize: 18, fontWeight: 600, color: INK, marginBottom: 8, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6 }}>Contact</h2>
            <p style={{ fontSize: 13, color: STONE, lineHeight: 1.75, margin: 0 }}>
              For security questions, data processing agreements, or to request a live walkthrough of our security controls: <a href="mailto:privacy@repready.site" style={{ color: NAVY }}>privacy@repready.site</a>
            </p>
          </section>

        </div>
      </div>
    </div>
  );
}
