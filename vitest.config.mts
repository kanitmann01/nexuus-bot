import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        // electron-vite's `?nodeWorker` import only resolves in the app build; unit tests
        // use an in-process worker that speaks the same protocol.
        find: /^\.\/csv-worker-host$/,
        replacement: resolve('src/main/workbook/csv-worker-host.test-double.ts'),
      },
    ],
  },
  test: {
    environment: 'jsdom',
    globalSetup: ['./vitest.global-electron.ts'],
    // Avoid concurrent xvfb-run display selection for the Electron feed tests.
    fileParallelism: false,
    setupFiles: ['./src/renderer/src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'e2e/**/*.test.ts', 'evals/**/*.test.ts'],
  },
})
