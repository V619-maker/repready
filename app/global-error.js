'use client'

import { useEffect } from 'react'

/**
 * Global Error Boundary — catches errors in root layout itself.
 * Must define its own <html> and <body> since root layout has failed.
 */
export default function GlobalError({ error, reset }) {
  useEffect(() => {
    console.error('[global-error-boundary]', JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      message: error?.message || 'Fatal error',
      digest: error?.digest,
      service: 'repready',
      component: 'global-error-boundary',
    }))
  }, [error])

  return (
    <html lang="en">
      <body style={{
        margin: 0,
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2rem',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        color: '#e2e8f0',
        background: '#0f172a',
      }}>
        <div style={{ maxWidth: '480px', textAlign: 'center' }}>
          <h2 style={{
            fontSize: '1.5rem',
            fontWeight: 700,
            marginBottom: '0.75rem',
            color: '#f87171',
          }}>
            Something went wrong
          </h2>
          <p style={{
            fontSize: '0.95rem',
            color: '#94a3b8',
            marginBottom: '1.5rem',
            lineHeight: 1.6,
          }}>
            RepReady encountered an unexpected error. Please refresh the page.
          </p>
          <button
            onClick={() => reset()}
            style={{
              padding: '0.6rem 1.5rem',
              borderRadius: '8px',
              border: 'none',
              background: '#3b82f6',
              color: '#fff',
              fontSize: '0.9rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  )
}
