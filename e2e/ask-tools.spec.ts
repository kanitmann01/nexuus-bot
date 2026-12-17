// #257: the packaged agent reads a store with the read-store tool. The stub
// answers the first round with a tool call and the second from the tool result
// it sees in the prompt, so a two-round ask is driven end to end.
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { APPROVE_TITLE, launch, seedProfile, startModelStub } from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const READ_STORE_CALL =
  '```nexuus-tool\n{"tool":"read-store","read":{"store":"inbox","unreadOnly":true}}\n```'
const TOOL_RESULT = /Tool read-store result:\n([\s\S]*?)\n\nContinue\./

/** The first inbox line the tool returned: "<id> <title> - <body>". */
const firstInboxLine = (prompt: string): { id: string; title: string } | null => {
  const result = TOOL_RESULT.exec(prompt)?.[1]
  const line = result?.split('\n')[2] ?? ''
  const match = /^(\S+) (.+?) - /.exec(line)
  return match?.[1] && match[2] ? { id: match[1], title: match[2] } : null
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('packaged ask: a read-store tool round feeds the item back and the answer names it', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const stub = await startModelStub({
    reply: (prompt) => {
      const item = firstInboxLine(prompt)
      if (!item) return READ_STORE_CALL
      return `The newest inbox item is "${item.title}" (${item.id}).`
    },
  })

  try {
    // Launch 1: finish setup so the profile is ready; the inbox gets its starter items.
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-tools')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    } finally {
      await first.close()
    }

    // Point the app at the stub and add the unread items the tool will read.
    seedProfile(userDataDir, stub.url)

    // Launch 2: one ask, two model rounds.
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await window.getByLabel('Ask a question').fill('What is the newest inbox item?')
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]').first()
      await expect(answer).toHaveAttribute('data-answer-state', 'complete')
      await expect(answer).toContainText(APPROVE_TITLE)
      // Display names only (D70): the item title, never its internal id.
      const sourceNames = answer.locator('ul li')
      await expect(sourceNames.filter({ hasText: APPROVE_TITLE })).toHaveCount(1)
      await expect(sourceNames.filter({ hasText: 'inbox:' })).toHaveCount(0)
    } finally {
      await app.close()
    }

    // Two stub calls for this ask (the desk's own model work is separate), and
    // the ledger agrees: both ask rounds are recorded.
    const askCalls = stub.calls.filter((call) =>
      call.question.includes('What is the newest inbox item?'),
    )
    expect(askCalls).toHaveLength(2)
    const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    try {
      const calls = db
        .prepare(
          "SELECT purpose, outcome FROM model_calls WHERE endpoint = ? AND purpose = 'ask' ORDER BY started_at",
        )
        .all(new URL(stub.url).origin) as { purpose: string; outcome: string }[]
      expect(calls).toEqual([
        { purpose: 'ask', outcome: 'complete' },
        { purpose: 'ask', outcome: 'complete' },
      ])
      await testInfo.attach('ask-tools-evidence.json', {
        body: JSON.stringify(
          { stubCalls: stub.calls.length, askCalls: askCalls.length, calls },
          null,
          2,
        ),
        contentType: 'application/json',
      })
    } finally {
      db.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
