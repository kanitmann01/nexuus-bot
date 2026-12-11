import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Real-model evals are deliberately outside the default `pnpm check` run:
// they need an endpoint and are evidence, not a PR gate.
export default defineConfig({
  resolve: {
    alias: [
      {
        // Same reason as vitest.config.mts: `?nodeWorker` only resolves in the
        // app build, and the eval runtime reaches the workbook reader.
        find: /^\.\/csv-worker-host$/,
        replacement: resolve('src/main/workbook/csv-worker-host.test-double.ts'),
      },
    ],
  },
  test: {
    environment: 'node',
    include: ['evals/**/*.eval.ts'],
    fileParallelism: false,
    // One case runs up to 13 sequential asks; each real call may take 60s.
    testTimeout: 900_000,
  },
})
