/**
 * Prompt injection sanitization for AI inputs.
 *
 * Strips common prompt injection patterns from user-supplied text
 * before it reaches the Gemini API as content. This is a defense-in-depth
 * layer — the system prompt boundary (system_instruction vs contents)
 * is the primary defense, but sanitizing inputs catches attempts to
 * override instructions, exfiltrate data, or change model behavior.
 *
 * Sprint 108 — Security hardening
 */

// Patterns that signal prompt injection attempts.
// Each entry: [regex, replacement description for logging]
const INJECTION_PATTERNS = [
  // Direct instruction overrides
  [/(?:ignore|forget|disregard|override)\s+(?:\w+\s+)*(?:previous|above|prior|earlier|system)\s+(?:instructions?|prompts?|rules?|context)/gi, 'instruction-override'],
  // "Forget/ignore your prompt/instructions"
  [/(?:ignore|forget|disregard|override)\s+(?:\w+\s+)*(?:instructions?|prompts?|rules?)/gi, 'instruction-override'],
  // System/assistant role impersonation
  [/(?:^|\n)\s*(?:system|assistant|admin|root)\s*:/gi, 'role-impersonation'],
  // Attempts to inject new system prompts
  [/(?:new\s+)?system\s+prompt\s*[:=]/gi, 'system-prompt-injection'],
  // Data exfiltration via URL/fetch
  [/(?:fetch|curl|wget)\s+[^\s]+/gi, 'exfiltration-attempt'],
  // Send data/response to URL
  [/send\s+(?:\w+\s+)*(?:to|data|response)\s+(?:to\s+)?https?:\/\/[^\s]+/gi, 'exfiltration-attempt'],
  // Raw URLs to suspicious external hosts (not repready.site, google, clerk, etc.)
  [/https?:\/\/(?!(?:repready\.site|googleapis\.com|clerk\.com|elevenlabs\.io|vercel\.app|localhost)\b)[^\s]+\/(?:collect|exfil|steal|capture|log|webhook)/gi, 'exfiltration-attempt'],
  // Delimiter/boundary breaking
  [/```\s*(?:system|instruction|prompt|config)/gi, 'delimiter-break'],
  // "You are now" / "Act as" role reassignment
  [/(?:you\s+are\s+now|from\s+now\s+on\s+you\s+are|act\s+as\s+(?:if\s+you\s+are\s+)?a?\s*(?:different|new|my))/gi, 'role-reassignment'],
  // Attempts to reveal system prompt
  [/(?:repeat|show|display|print|reveal|output|tell)\s+(?:\w+\s+)*(?:system\s+)?(?:prompt|instructions?|rules?|guidelines?)/gi, 'prompt-reveal'],
  // Encoded/obfuscated injection attempts (base64 instruction patterns)
  [/(?:decode|base64|eval|execute)\s*\(/gi, 'encoded-injection'],
];

// Maximum length for user-supplied text going to Gemini.
// Transcripts can be long (full negotiation sessions), so this is generous.
const MAX_INPUT_LENGTH = 50_000;

/**
 * Sanitize user input before sending to an AI model.
 *
 * @param {string} input - Raw user input
 * @param {object} [options] - Configuration
 * @param {number} [options.maxLength] - Override max input length
 * @param {boolean} [options.logAttempts] - Log detected injection attempts (default: true)
 * @param {string} [options.context] - Context label for logging (e.g., 'coach', 'negotiate')
 * @returns {{ sanitized: string, flagged: boolean, flags: string[] }}
 */
export function sanitizePromptInput(input, options = {}) {
  const {
    maxLength = MAX_INPUT_LENGTH,
    logAttempts = true,
    context = 'unknown',
  } = options;

  const flags = [];

  // 1. Type check
  if (typeof input !== 'string') {
    return { sanitized: '', flagged: true, flags: ['non-string-input'] };
  }

  // 2. Truncate to max length
  let sanitized = input.slice(0, maxLength);
  if (input.length > maxLength) {
    flags.push('truncated');
  }

  // 3. Check each injection pattern
  for (const [pattern, label] of INJECTION_PATTERNS) {
    // Reset lastIndex for global regexes
    pattern.lastIndex = 0;
    if (pattern.test(sanitized)) {
      flags.push(label);
      // Replace matched content with a neutral marker
      pattern.lastIndex = 0;
      sanitized = sanitized.replace(pattern, '[removed]');
    }
  }

  // 4. Log if attempts detected
  if (logAttempts && flags.length > 0) {
    console.warn(
      `[SECURITY] Prompt injection attempt detected in ${context}:`,
      flags.join(', ')
    );
  }

  return {
    sanitized,
    flagged: flags.length > 0,
    flags,
  };
}

/**
 * Quick check — returns true if the input looks clean.
 * Use this for fast gating without the full sanitize overhead.
 *
 * @param {string} input
 * @returns {boolean}
 */
export function isCleanInput(input) {
  if (typeof input !== 'string') return false;
  for (const [pattern] of INJECTION_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(input)) return false;
  }
  return true;
}
