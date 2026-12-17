import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { APPROVE_ITEM, actionFence, launch, seedProfile, startModelStub } from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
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
test('packaged activity trail shows each call text and blocks unconfigured calls', async ({}, testInfo) => {
  const configured = makeUserDataDir()
  const unconfigured = makeUserDataDir()
  const missingKey = makeUserDataDir()
  const stub = await startModelStub()
  try {
    // A fresh profile has a key but no endpoint: prove the UI and ledger state.
    const blockedApp = await launch(unconfigured)
    try {
      const window = await blockedApp.firstWindow()
      await enterDesk(window, 'sk-e2e-ledger')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await window.getByLabel('Ask a question').fill('E2E-APPROVE blocked request')
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]')
      await expect(answer).toHaveAttribute('data-answer-state', 'failed')
      await expect(answer).toHaveAttribute('data-error-code', 'MODEL_NOT_CONFIGURED')
      await expect(answer.locator('[data-blocked]')).toContainText('nothing was sent')
      await expect(answer.getByRole('button', { name: 'Add AI key' })).toBeVisible()
      await answer.getByRole('button', { name: 'Add AI key' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Settings')
      await expect(window.getByLabel(/^AI key/)).toBeFocused()
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Activity' })
        .click()
      await expect(window.getByRole('heading', { name: 'Activity' })).toBeVisible()
      await expect(window.locator('[data-ledger-row]')).toHaveCount(0)
    } finally {
      await blockedApp.close()
    }
    const emptyEndpointRows = ledgerRowCount(unconfigured)
    expect(emptyEndpointRows).toBe(0)

    // Enter the desk first, then remove the key. A non-loopback endpoint still
    // refuses without a key; a loopback server is covered by the model-client
    // test, where it is allowed and sends no Authorization header.
    const noKeyApp = await launch(missingKey)
    try {
      const window = await noKeyApp.firstWindow()
      await enterDesk(window, 'sk-e2e-ledger')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(window.getByRole('heading', { name: 'Opening brief' })).toBeVisible()
      seedProfile(missingKey, 'https://blocked.invalid/v1')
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
      await expect(answer.getByRole('button', { name: 'Add AI key' })).toBeVisible()
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Activity' })
        .click()
      await expect(window.getByRole('heading', { name: 'Activity' })).toBeVisible()
      await expect(window.locator('[data-ledger-row]')).toHaveCount(0)
    } finally {
      await noKeyApp.close()
    }
    const missingKeyRows = ledgerRowCount(missingKey)
    expect(missingKeyRows).toBe(0)

    // Initialize a separate profile, then set its endpoint exactly as the ask proof does.
    const first = await launch(configured)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-ledger')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    } finally {
      await first.close()
    }
    seedProfile(configured, stub.url)
    const app = await launch(configured)
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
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
        request_text: string | null
        response_text: string | null
        request_truncated: number
        response_truncated: number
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
        .getByRole('button', { name: 'Activity' })
        .click()
      const row = window.locator('[data-ledger-row]').filter({
        has: window.locator(
          `[data-activity-time][datetime="${new Date(record.started_at).toISOString()}"]`,
        ),
      })
      await expect(row).toHaveCount(1)
      await expect(row.locator('[data-activity-target]')).toHaveText(record.endpoint)
      await expect(row.locator('[data-activity-time]')).toHaveAttribute(
        'datetime',
        new Date(record.started_at).toISOString(),
      )
      await expect(row.locator('[data-activity-time]')).not.toBeEmpty()
      await expect(row).toContainText('Complete')
      await row.getByRole('button').click()
      const detail = window.getByRole('region', { name: 'Model call detail' })
      const fields: [string, string][] = [
        ['Call', `${record.id.slice(0, 8)}…`],
        ['Endpoint', record.endpoint],
        ['Purpose', 'Ask'],
        ['Outcome', 'Complete'],
        ['Duration', `${record.duration_ms} ms`],
        ['Request size', `${record.request_bytes} bytes`],
        ['Response size', `${record.response_bytes} bytes`],
      ]
      for (const [label, value] of fields) {
        await expect(detail.locator('dt').filter({ hasText: label }).locator('+ dd')).toHaveText(
          value,
        )
      }
      await expect(
        detail.locator('dt').filter({ hasText: 'Started' }).locator('+ dd time'),
      ).toHaveAttribute('title', new Date(record.started_at).toISOString())
      await expect(
        detail.locator('dt').filter({ hasText: 'Call' }).locator('+ dd'),
      ).toHaveAttribute('title', record.id)
      await expect(detail.locator('[data-ledger-request-bytes]')).toHaveText(
        `${askCalls[0]?.requestBytes} bytes`,
      )
      await expect(detail.locator('[data-ledger-request-text]')).toBeVisible()
      await expect(detail.locator('[data-ledger-response-text]')).toBeVisible()
      const shownRequest = await detail.locator('[data-ledger-request-text]').textContent()
      const shownResponse = await detail.locator('[data-ledger-response-text]').textContent()
      const stubReply = `Looking at your desk now.${actionFence(APPROVE_ITEM)}`
      // The screen shows byte for byte what crossed the wire, both ways.
      expect(shownRequest).toBe(askCalls[0]?.raw)
      expect(shownResponse).toBe(stubReply)
      const screenshot = testInfo.outputPath('statement-7-activity.png')
      await window.screenshot({ path: screenshot })
      await testInfo.attach('statement-7-activity.png', {
        path: screenshot,
        contentType: 'image/png',
      })
      const evidence = testInfo.outputPath('statement-7-activity.json')
      writeFileSync(
        evidence,
        `${JSON.stringify(
          {
            recordedAt: new Date().toISOString(),
            record,
            stubRequestCount: askCalls.length,
            stubRequestBytes: askCalls[0]?.requestBytes,
            stubReceivedQuestion: askCalls[0]?.question.includes(question),
            stubRawBody: askCalls[0]?.raw,
            stubReply,
            shownRequestText: shownRequest,
            shownResponseText: shownResponse,
            requestTextEqualsWire: shownRequest === askCalls[0]?.raw,
            responseTextEqualsReply: shownResponse === stubReply,
            emptyEndpointRows,
            missingKeyRows,
          },
          null,
          2,
        )}\n`,
      )
      await testInfo.attach('statement-7-activity.json', {
        path: evidence,
        contentType: 'application/json',
      })
    } finally {
      await app.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(configured)
    removeUserDataDir(unconfigured)
    removeUserDataDir(missingKey)
  }
})
