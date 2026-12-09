// #42: the packaged app asks a question end to end against a local SSE stub,
// shows the answer with a real source, and turns the streamed proposal into an
// approval card. Approve must execute once; dismiss must execute nothing.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

/** One model request the stub answered; the count is the real call count. */
interface StubCall {
  readonly question: string
}

/** The two inbox items the run acts on: one approved, one dismissed. */
const APPROVE_ITEM = 'e2e-approve'
const DISMISS_ITEM = 'e2e-dismiss'
const APPROVE_TITLE = 'Approve this item'
const DISMISS_TITLE = 'Dismiss this item'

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

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })

/** The one fenced block the action parser accepts, at the very end of the answer. */
const actionFence = (itemId: string): string =>
  `\n\n\`\`\`nexuus-action\n${JSON.stringify({
    action: 'inbox.mark_read',
    params: { itemId },
  })}\n\`\`\``

const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`

/**
 * An OpenAI-compatible SSE stub. It streams a first fragment immediately and
 * the rest (plus the proposal fence) after `holdMs`, so the test can observe
 * the answer in its streaming state before it completes. The question in the
 * request body selects which inbox item the trailing proposal targets.
 */
const startModelStub = async (
  holdMs: number,
): Promise<{
  url: string
  calls: StubCall[]
  close: () => Promise<void>
}> => {
  const calls: StubCall[] = []
  const answer = (res: ServerResponse, itemId: string): void => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(sse({ choices: [{ index: 0, delta: { content: 'Looking at ' } }] }))
    setTimeout(() => {
      res.write(sse({ choices: [{ index: 0, delta: { content: 'your desk now.' } }] }))
      res.write(sse({ choices: [{ index: 0, delta: { content: actionFence(itemId) } }] }))
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
      res.end('data: [DONE]\n\n')
    }, holdMs)
  }
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const parsed = JSON.parse(body) as { messages?: { content?: string }[] }
      const question = parsed.messages?.[0]?.content ?? ''
      calls.push({ question })
      if (question.includes('E2E-APPROVE')) answer(response, APPROVE_ITEM)
      else if (question.includes('E2E-DISMISS')) answer(response, DISMISS_ITEM)
      else {
        response.writeHead(400)
        response.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  }
}

/** Launches the packaged app on one profile with the native-confirm e2e seam on. */
const launch = (userDataDir: string) =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
    env: {
      ...(process.env as Record<string, string>),
      // Never let a developer override redirect the database out of the profile.
      NEXUUS_DATA_DIR: '',
      // The native confirmation is the real dialog; this seam decides it in e2e.
      NEXUUS_E2E_AUTO_CONFIRM: '1',
    },
  })

/** Writes the connection and the two unread inbox items into the profile's DB. */
const seedProfile = (userDataDir: string, baseUrl: string): void => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      baseUrl,
      Date.now(),
    )
    const insert = db.prepare(
      'INSERT OR REPLACE INTO inbox_items (id, title, body, source, received_at, read) VALUES (?, ?, ?, ?, ?, 0)',
    )
    insert.run(
      APPROVE_ITEM,
      APPROVE_TITLE,
      'Mark this item read when the test approves it.',
      'E2E',
      Date.now(),
    )
    insert.run(
      DISMISS_ITEM,
      DISMISS_TITLE,
      'Leave this item unread when the test dismisses it.',
      'E2E',
      Date.now() - 1000,
    )
  } finally {
    db.close()
  }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('packaged ask: streams an answer with a source, then approves one action and dismisses another', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const stub = await startModelStub(2000)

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

      // Statement 1: ask in the box; the answer streams in and names a source.
      await input.fill('E2E-APPROVE please mark this inbox item read')
      await askButton.click()
      const firstAnswer = answers.first()
      await expect(firstAnswer).toHaveAttribute('data-answer-state', 'streaming')
      await expect(firstAnswer).toContainText('Looking at')
      await expect(firstAnswer).not.toContainText('your desk now.')
      await expect(firstAnswer).toHaveAttribute('data-answer-state', 'complete')
      await expect(firstAnswer).toContainText('Looking at your desk now.')
      const sourceNames = await firstAnswer.locator('ul li').allTextContents()
      expect(sourceNames.length).toBeGreaterThan(0)
      expect(sourceNames).toContain(APPROVE_TITLE)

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
      const dismissCard = window.getByRole('region', { name: 'Proposed action' })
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
      const calls = db
        .prepare('SELECT purpose, outcome FROM model_calls ORDER BY started_at')
        .all() as { purpose: string; outcome: string }[]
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
      expect(stub.calls).toHaveLength(2)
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
