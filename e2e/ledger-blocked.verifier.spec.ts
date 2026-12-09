// Verifier: the existing blocked case never gives the app a URL for its stub, so
// "stub saw 0 requests" cannot fail. Here the saved base URL points at the live
// stub's host:port but is unusable (ftp scheme), so any send (e.g. a scheme
// "repair" fallback) would be observed by the stub and the ledger.
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, seedProfile, startModelStub } from './ask-helpers'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('an unusable saved endpoint that points at a live stub sends nothing and records no ledger row', async ({}) => {
  const dir = makeUserDataDir()
  const stub = await startModelStub()
  try {
    const first = await launch(dir)
    try {
      const window = await first.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-blocked')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    } finally {
      await first.close()
    }
    // Not http(s): the app must treat this as unconfigured. The host:port is the live stub's.
    seedProfile(dir, stub.url.replace('http:', 'ftp:'))
    const app = await launch(dir)
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await window.getByLabel('Ask a question').fill('E2E-APPROVE endpoint unusable')
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]')
      await expect(answer).toHaveAttribute('data-answer-state', 'failed')
      await expect(answer).toHaveAttribute('data-error-code', 'MODEL_NOT_CONFIGURED')
      await expect(answer.locator('[data-blocked]')).toContainText('nothing was sent')
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Ledger' })
        .click()
      await expect(window.getByText('No model calls have been recorded.')).toBeVisible()
      await expect(window.locator('[data-ledger-row]')).toHaveCount(0)
    } finally {
      await app.close()
    }
    expect(stub.requestCount).toBe(0)
    const check = new Database(join(dir, 'data', 'nexuus.db'), { readonly: true })
    try {
      expect(check.prepare('SELECT count(*) AS n FROM model_calls').get()).toEqual({ n: 0 })
    } finally {
      check.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(dir)
  }
})
