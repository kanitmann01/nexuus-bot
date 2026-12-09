import { defineConfig } from 'vitest/config'

// Real-model evals are deliberately outside the default `pnpm check` run:
// they need an endpoint and are evidence, not a PR gate.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['evals/**/*.eval.ts'],
    fileParallelism: false,
    // One case runs up to 13 sequential asks; each real call may take 60s.
    testTimeout: 900_000,
  },
})
