import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globalSetup: ['./vitest.global-electron.ts'],
    // Avoid concurrent xvfb-run display selection for the Electron feed tests.
    fileParallelism: false,
    setupFiles: ['./src/renderer/src/test-setup.ts'],
    include: [
      'src/**/*.test.{ts,tsx}',
      'e2e/**/*.test.ts',
      'evals/**/*.test.ts',
      'harness/**/*.test.ts',
    ],
  },
})
