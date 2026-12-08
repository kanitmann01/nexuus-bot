import { defineConfig } from '@playwright/test'

// The smoke drives the packaged Electron app through `_electron`, so there is
// no browser project to configure - only the test files and their timeouts.
export default defineConfig({
  testDir: './e2e',
  // Only the packaged E2Es; the e2e folder also holds Vitest unit tests.
  testMatch: '**/*.spec.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? 'github' : 'list',
  use: { trace: 'retain-on-failure' },
})
