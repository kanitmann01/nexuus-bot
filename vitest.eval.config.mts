import { defineConfig } from 'vitest/config'

// Real-model evals are deliberately outside the default `pnpm check` run:
// they need an endpoint and are evidence, not a PR gate.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['evals/**/*.eval.ts'],
    fileParallelism: false,
    testTimeout: 180_000,
  },
})
