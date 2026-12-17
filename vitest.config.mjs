import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    // Include vitest-based test files only.
    // Plain node:assert test files (*.test.mjs) are run via `node` in npm test script.
    // Files listed here use vitest describe/it/expect/vi APIs.
    include: [
      'lib/**/*.vitest.mjs',
      'lib/sanitize.test.mjs',
      'lib/api-error.test.mjs',
      'lib/db.test.mjs',
      'lib/logger.test.vitest.mjs',
      'lib/rateLimit.test.vitest.mjs',
      'lib/dataRetention.test.vitest.mjs',
    ],
    testTimeout: 10_000,
  },
  resolve: {
    alias: {
      // Mock next/server for unit tests — avoids needing the full Next.js runtime
      'next/server': path.resolve('./lib/__mocks__/next-server.mjs'),
      '@': path.resolve('.'),
    },
  },
})
