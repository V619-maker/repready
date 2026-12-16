'use client'

import { useEffect } from 'react'

/**
 * Next.js Error Boundary — catches runtime errors in any route segment.
 * Renders a user-friendly fallback and logs the error for observability.
 */
export default function Error({ error, reset }) {
  useEffect(() => {
    // Log to console for Vercel's log drain to pick up
    console.error('[error-boundary]', JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      message: error?.message || 'Unknown error',
      digest: error?.digest,
      service: 'repready',
      component: 'error-boundary',
    }))
  }, [error])

  return (
    <div style={{
      minHeight: '60vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '2rem',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      color: '#e2e8f0',
      background: '#0f172a',
    }}>
      <div style={{
        maxWidth: '480px',
        textAlign: 'center',
      }}>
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
          An unexpected error occurred. Your data is safe — please try again.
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
        {error?.digest && (
          <p style={{
            marginTop: '1rem',
            fontSize: '0.75rem',
            color: '#64748b',
          }}>
            Error ID: {error.digest}
          </p>
        )}
      </div>
    </div>
  )
}
