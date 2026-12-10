// #42: the packaged app asks a question end to end against a local SSE stub,
// shows the answer with a real source, and turns the streamed proposal into an
// approval card. Approve must execute once; dismiss must execute nothing.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import {
  APPROVE_ITEM,
  APPROVE_TITLE,
  DISMISS_ITEM,
  DISMISS_TITLE,
  launch,
  seedProfile,
  startModelStub,
} from './ask-helpers'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const CSV_HEADER = 'id,text,amount_cents,updated_at'
/** v1 is read at the first launch, so the desk records a baseline. */
const WORKBOOK_V1 = [CSV_HEADER, 'inv-a,Keep row,1000,2026-03-01T00:00:00Z', ''].join('\n')
/** v2 adds one row, so the ask context has a real workbook delta to read. */
const WORKBOOK_V2 = [
  CSV_HEADER,
  'inv-a,Keep row,1000,2026-03-01T00:00:00Z',
  'inv-b,New row,1250,2026-03-02T00:00:00Z',
  '',
].join('\n')

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('packaged ask: streams an answer with a source, then approves one action and dismisses another', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const stub = await startModelStub()

  try {
    mkdirSync(join(userDataDir, 'data'), { recursive: true })
    writeFileSync(join(userDataDir, 'data', 'workbook.csv'), WORKBOOK_V1)

    // Launch 1: enter the key and let the desk read once, which records the workbook baseline.
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      await expect(heading).toHaveText('Arrival')
      await window.getByLabel('AI key').fill('sk-e2e-ask')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(heading).toHaveText('Desk')
      await expect(window.getByRole('heading', { name: 'Opening brief' })).toBeVisible()
    } finally {
      await first.close()
    }

    // Point the app at the stub, add the unread items, and make the workbook change.
    seedProfile(userDataDir, stub.url)
    writeFileSync(join(userDataDir, 'data', 'workbook.csv'), WORKBOOK_V2)

    // Launch 2: the real ask UI drives the real ask:start against the stub.
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      const input = window.getByLabel('Ask a question')
      const askButton = window.getByRole('button', { name: 'Ask' })
      const answers = window.locator('[data-answer-state]')

      // Starters come from the real desk: the workbook change and the unread mail.
      const starters = window.getByRole('list', { name: 'Starter questions' })
      await expect(starters).toBeVisible()
      await expect(starters).toContainText(APPROVE_TITLE)
      // The workbook row added since the baseline is a starter too: the list
      // reflects the real combined desk view, not only the mail.
      await expect(starters.locator('[data-starter-source="workbook"]')).toContainText('New row')

      // Statement 1: ask in the box; the answer streams in and names a source.
      await input.fill('E2E-APPROVE please mark this inbox item read')
      await askButton.click()
      const firstAnswer = answers.first()
      await expect(firstAnswer).toHaveAttribute('data-answer-state', 'streaming')
      await expect(firstAnswer).toContainText('Looking at')
      // The stub holds the rest, so this is a state assertion, not a timing race.
      await expect(firstAnswer).not.toContainText('your desk now.')
      stub.release()
      await expect(firstAnswer).toHaveAttribute('data-answer-state', 'complete')
      await expect(firstAnswer).toContainText('Looking at your desk now.')
      const sourceNames = firstAnswer.locator('ul li')
      await expect(sourceNames).not.toHaveCount(0)
      await expect(sourceNames.filter({ hasText: APPROVE_TITLE })).toHaveCount(1)
      // The workbook v2 row reached the model, proving the context reader end to end.
      expect(stub.calls.find((call) => call.question.includes('E2E-APPROVE'))?.prompt).toContain(
        'inv-b | New row | $12.50',
      )

      // Statement 2: the streamed proposal arrives as an approval card.
      const approveCard = window.getByRole('region', { name: 'Proposed action' })
      await expect(approveCard).toBeVisible()
      await expect(approveCard).toContainText('Mark inbox item as read')
      await expect(approveCard).toContainText(APPROVE_TITLE)

      // Statement 3a: approving runs the action once (the native confirm is auto-approved).
      await approveCard.getByRole('button', { name: 'Approve' }).click()
      await expect(approveCard.getByText('Marked as read')).toBeVisible()
      const approveShot = testInfo.outputPath('ask-approve.png')
      await window.screenshot({ path: approveShot })
      await testInfo.attach('ask-approve.png', { path: approveShot, contentType: 'image/png' })

      // Statement 3b: a second ask proposes the other item, and dismissing runs nothing.
      await input.fill('E2E-DISMISS please leave this inbox item alone')
      await askButton.click()
      const secondAnswer = answers.last()
      await expect(secondAnswer).toHaveAttribute('data-answer-state', 'complete')
      const dismissCard = secondAnswer.getByRole('region', { name: 'Proposed action' })
      await expect(dismissCard).toContainText(DISMISS_TITLE)
      await dismissCard.getByRole('button', { name: 'Dismiss' }).click()
      await expect(dismissCard.getByText('Dismissed; nothing changed')).toBeVisible()
      const dismissShot = testInfo.outputPath('ask-dismiss.png')
      await window.screenshot({ path: dismissShot })
      await testInfo.attach('ask-dismiss.png', { path: dismissShot, contentType: 'image/png' })
    } finally {
      await app.close()
    }

    // Statement 3 evidence from committed state, not process existence.
    const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    let evidence: Record<string, unknown>
    try {
      const inbox = db
        .prepare('SELECT id, read FROM inbox_items WHERE id IN (?, ?) ORDER BY id')
        .all(APPROVE_ITEM, DISMISS_ITEM) as { id: string; read: number }[]
      const receipts = db
        .prepare('SELECT proposal_id, item_id FROM action_receipts ORDER BY executed_at')
        .all() as { proposal_id: string; item_id: string }[]
      // Only the rows this run produced: the stub's origin is unique per run.
      const calls = db
        .prepare(
          'SELECT purpose, outcome FROM model_calls WHERE endpoint = ? AND purpose = ? ORDER BY started_at',
        )
        .all(new URL(stub.url).origin, 'ask') as { purpose: string; outcome: string }[]
      const read = (id: string): number => inbox.find((row) => row.id === id)?.read ?? -1
      const approveReceipts = receipts.filter((row) => row.item_id === APPROVE_ITEM)
      const dismissReceipts = receipts.filter((row) => row.item_id === DISMISS_ITEM)

      evidence = {
        recordedAt: new Date().toISOString(),
        platform: process.platform,
        stub: {
          requestCount: stub.calls.length,
          questions: stub.calls.map((call) => call.question.slice(-80)),
        },
        approve: {
          itemId: APPROVE_ITEM,
          read: read(APPROVE_ITEM),
          receiptCount: approveReceipts.length,
        },
        dismiss: {
          itemId: DISMISS_ITEM,
          read: read(DISMISS_ITEM),
          receiptCount: dismissReceipts.length,
        },
        receipts,
        modelCalls: calls,
      }

      // One stub call per ask, and the ledger agrees.
      expect(
        stub.calls.filter(
          (call) => call.question.includes('E2E-APPROVE') || call.question.includes('E2E-DISMISS'),
        ),
      ).toHaveLength(2)
      expect(calls).toHaveLength(2)
      expect(calls.every((row) => row.purpose === 'ask' && row.outcome === 'complete')).toBe(true)
      // Approve: the item is read and exactly one receipt exists.
      expect(read(APPROVE_ITEM)).toBe(1)
      expect(approveReceipts).toHaveLength(1)
      // Dismiss: nothing changed and no receipt was written.
      expect(read(DISMISS_ITEM)).toBe(0)
      expect(dismissReceipts).toHaveLength(0)
    } finally {
      db.close()
    }

    const evidencePath = testInfo.outputPath('ask-evidence.json')
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
    await testInfo.attach('ask-evidence.json', {
      path: evidencePath,
      contentType: 'application/json',
    })
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
