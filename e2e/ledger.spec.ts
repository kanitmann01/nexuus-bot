import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, seedProfile, startModelStub } from './ask-helpers'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const ledgerRowCount = (dir: string): number => {
  const db = new Database(join(dir, 'data', 'nexuus.db'), { readonly: true })
  try {
    return (db.prepare('SELECT count(*) AS n FROM model_calls').get() as { n: number }).n
  } finally {
    db.close()
  }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('packaged ledger shows metadata and blocks unconfigured calls', async ({}, testInfo) => {
  const configured = makeUserDataDir()
  const unconfigured = makeUserDataDir()
  const missingKey = makeUserDataDir()
  const stub = await startModelStub()
  const blockedStub = await startModelStub()
  try {
    // A fresh profile has a key but no endpoint: prove the UI and ledger state.
    const blockedApp = await launch(unconfigured)
    try {
      const window = await blockedApp.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-ledger')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await window.getByLabel('Ask a question').fill('E2E-APPROVE blocked request')
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]')
      await expect(answer).toHaveAttribute('data-answer-state', 'failed')
      await expect(answer).toHaveAttribute('data-error-code', 'MODEL_NOT_CONFIGURED')
      await expect(answer.locator('[data-blocked]')).toContainText('nothing was sent')
      await expect(answer.getByRole('button', { name: 'Open AI settings' })).toBeVisible()
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Ledger' })
        .click()
      await expect(window.getByText('No model calls have been recorded.')).toBeVisible()
      await expect(window.locator('[data-ledger-row]')).toHaveCount(0)
    } finally {
      await blockedApp.close()
    }
    const emptyEndpointRows = ledgerRowCount(unconfigured)
    expect(emptyEndpointRows).toBe(0)

    // Enter the desk first, then remove the key and save the live stub address.
    // Any unintended fetch has a real destination and increments its counter.
    const noKeyApp = await launch(missingKey)
    try {
      const window = await noKeyApp.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-ledger')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(window.getByRole('heading', { name: 'Opening brief' })).toBeVisible()
      seedProfile(missingKey, blockedStub.url)
      const db = new Database(join(missingKey, 'data', 'nexuus.db'))
      try {
        expect(
          db.prepare('DELETE FROM secrets WHERE name = ?').run('ai-provider-key').changes,
        ).toBe(1)
      } finally {
        db.close()
      }
      await window.getByLabel('Ask a question').fill('E2E-APPROVE missing key')
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]')
      await expect(answer).toHaveAttribute('data-answer-state', 'failed')
      await expect(answer).toHaveAttribute('data-error-code', 'MODEL_NOT_CONFIGURED')
      await expect(answer.locator('[data-blocked]')).toContainText('nothing was sent')
      await expect(answer.getByRole('button', { name: 'Open AI settings' })).toBeVisible()
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Ledger' })
        .click()
      await expect(window.getByText('No model calls have been recorded.')).toBeVisible()
      await expect(window.locator('[data-ledger-row]')).toHaveCount(0)
    } finally {
      await noKeyApp.close()
    }
    const missingKeyRows = ledgerRowCount(missingKey)
    const missingKeyRequests = blockedStub.requestCount
    expect(missingKeyRows).toBe(0)
    expect(missingKeyRequests).toBe(0)

    // Initialize a separate profile, then set its endpoint exactly as the ask proof does.
    const first = await launch(configured)
    try {
      const window = await first.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-ledger')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    } finally {
      await first.close()
    }
    seedProfile(configured, stub.url)
    const app = await launch(configured)
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      const question = 'E2E-APPROVE ledger payload proof π'
      await window.getByLabel('Ask a question').fill(question)
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]')
      await expect(answer).toHaveAttribute('data-answer-state', 'streaming')
      stub.release()
      await expect(answer).toHaveAttribute('data-answer-state', 'complete')
      const askCalls = stub.calls.filter((call) => call.question.includes(question))
      expect(askCalls).toHaveLength(1)
      const db = new Database(join(configured, 'data', 'nexuus.db'), { readonly: true })
      let record: {
        id: string
        endpoint: string
        started_at: number
        purpose: string
        outcome: string
        duration_ms: number
        request_bytes: number
        response_bytes: number
      }
      try {
        record = db
          .prepare("SELECT * FROM model_calls WHERE purpose = 'ask'")
          .get() as typeof record
      } finally {
        db.close()
      }
      expect(record.endpoint).toBe(new URL(stub.url).origin)
      expect(record.outcome).toBe('complete')
      expect(record.request_bytes).toBe(askCalls[0]?.requestBytes)
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Ledger' })
        .click()
      const row = window
        .locator('[data-ledger-row]')
        .filter({ has: window.locator('[data-ledger-purpose]', { hasText: 'ask' }) })
      await expect(row).toHaveCount(1)
      await expect(row.locator('[data-ledger-endpoint]')).toHaveText(record.endpoint)
      await expect(row.locator('[data-ledger-time]')).toHaveAttribute(
        'datetime',
        new Date(record.started_at).toISOString(),
      )
      await expect(row.locator('[data-ledger-time]')).not.toBeEmpty()
      await expect(row.locator('[data-ledger-purpose]')).toHaveText('ask')
      await expect(row).toContainText('complete')
      await row.getByRole('button').click()
      const detail = window.getByRole('region', { name: 'Ledger detail' })
      const fields: [string, string][] = [
        ['Call ID', record.id],
        ['Endpoint', record.endpoint],
        ['Purpose', record.purpose],
        ['Outcome', record.outcome],
        ['Duration (ms)', String(record.duration_ms)],
        ['Request bytes', String(record.request_bytes)],
        ['Response bytes', String(record.response_bytes)],
      ]
      for (const [label, value] of fields) {
        await expect(detail.locator('dt').filter({ hasText: label }).locator('+ dd')).toHaveText(
          value,
        )
      }
      await expect(
        detail.locator('dt').filter({ hasText: 'Started at' }).locator('+ dd'),
      ).toHaveText(new Date(record.started_at).toISOString())
      await expect(detail).toContainText('Request and response text are not stored by design.')
      await expect(detail.locator('[data-ledger-request-bytes]')).toHaveText(
        String(askCalls[0]?.requestBytes),
      )
      const screenshot = testInfo.outputPath('statement-7-ledger.png')
      await window.screenshot({ path: screenshot })
      await testInfo.attach('statement-7-ledger.png', {
        path: screenshot,
        contentType: 'image/png',
      })
      const evidence = testInfo.outputPath('statement-7-ledger.json')
      writeFileSync(
        evidence,
        `${JSON.stringify({ recordedAt: new Date().toISOString(), record, stubRequestCount: askCalls.length, stubRequestBytes: askCalls[0]?.requestBytes, stubReceivedQuestion: askCalls[0]?.question.includes(question), emptyEndpointRows, missingKeyRows, missingKeyRequests }, null, 2)}\n`,
      )
      await testInfo.attach('statement-7-ledger.json', {
        path: evidence,
        contentType: 'application/json',
      })
    } finally {
      await app.close()
    }
  } finally {
    await stub.close()
    await blockedStub.close()
    removeUserDataDir(configured)
    removeUserDataDir(unconfigured)
    removeUserDataDir(missingKey)
  }
})
