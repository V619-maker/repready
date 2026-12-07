import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Only pick up files explicitly named *.vitest.mjs (or .ts)
    // so existing node:assert tests don't get double-run
    include: ['lib/**/*.vitest.mjs'],
    testTimeout: 10_000,
  },
})
