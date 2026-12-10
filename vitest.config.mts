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
    include: ['src/**/*.test.{ts,tsx}', 'e2e/**/*.test.ts', 'evals/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // Coverage is of product source, not "files a test happened to import":
      // include lists every source file, so an untested module reports 0%
      // instead of disappearing from the report.
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        // Electron entry points: they only run inside the app, never in a test
        // process (main lifecycle, the preload bridge, the renderer mount).
        'src/main/index.ts',
        'src/preload/index.ts',
        'src/renderer/src/main.tsx',
        // Test harness and type declarations, not product code.
        'src/renderer/src/test-setup.ts',
        'src/**/*.d.ts',
        // Fixtures, not product source: the xlsx test builder and the
        // child-process updater runner. The runner is spawned by the updater
        // tests, so it reports 0% here by construction and would drag the
        // aggregate down for no information.
        'src/main/workbook/__fixtures__/**',
        'src/main/updater/fixtures/**',
      ],
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: './coverage',
      // Keep the table visible when a test fails, so the number is not lost.
      reportOnFailure: true,
      // Ratchet, not an aspirational percentage (decision D59): each value is
      // the measured baseline rounded down to the integer. Raising the gate
      // means raising these numbers in the same PR that raises coverage.
      //
      // `perFile` is deliberately not set. The honest include contains
      // src/main/database/paths.ts, an Electron-only resolver no unit test can
      // import, at 0%; a per-file gate would have to be 0 for main, which is an
      // amnesty in disguise. Per-product-area aggregates below are finer than a
      // single repo number without that loophole.
      thresholds: {
        statements: 89,
        branches: 80,
        functions: 91,
        lines: 92,
        'src/main/**': { statements: 89, branches: 78, functions: 90, lines: 92 },
        'src/renderer/**': { statements: 88, branches: 83, functions: 92, lines: 91 },
        'src/shared/**': { statements: 99, branches: 93, functions: 100, lines: 98 },
      },
    },
  },
})
