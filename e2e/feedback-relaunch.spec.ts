// A scripted endpoint proves packaged wiring, persistence, IPC and ledger mechanics,
// not learning. Real-model learning needs the scenario eval with an owner-configured endpoint.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, type TestInfo, test } from '@playwright/test'
import Database from 'better-sqlite3'
import {
  APPROVE_ITEM,
  actionFence,
  DISMISS_ITEM,
  launch,
  seedProfile,
  startModelStub,
} from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const BELIEF = 'Ask before marking dismissed items read; accepted items can be marked read.'
const tool = (request: object): string =>
  `\n\`\`\`nexuus-tool\n${JSON.stringify(request)}\n\`\`\`\n`
const rows = (dir: string, sql: string): Record<string, unknown>[] => {
  const db = new Database(join(dir, 'data', 'nexuus.db'), { readonly: true })
  try {
    return db.prepare(sql).all() as Record<string, unknown>[]
  } finally {
    db.close()
  }
}
const check = async (
  window: Page,
  info: TestInfo,
  name: string,
  actual: unknown,
  expected: unknown,
) => {
  const image = info.outputPath(`${name}.png`)
  const log = info.outputPath(`${name}.json`)
  await window.screenshot({ path: image })
  writeFileSync(log, `${JSON.stringify({ name, actual }, null, 2)}\n`)
  await info.attach(`${name}.png`, { path: image, contentType: 'image/png' })
  await info.attach(`${name}.json`, { path: log, contentType: 'application/json' })
  expect(actual, name).toEqual(expected)
}
const ask = async (window: Page, question: string) => {
  const answers = window.locator('[data-answer-state]')
  const index = await answers.count()
  await window.getByLabel('Ask a question').fill(question)
  await window.getByRole('button', { name: 'Ask' }).click()
  const answer = answers.nth(index)
  await expect(answer).toHaveAttribute('data-answer-state', 'complete')
  return answer
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('packaged feedback and cited belief survive relaunch; settled dismissal is not reproposed', async ({}, info) => {
  const dir = makeUserDataDir()
  const beforeCalls: Record<string, unknown>[][] = []
  const stub = await startModelStub({
    onRequest: () =>
      beforeCalls.push(
        rows(
          dir,
          "SELECT id, endpoint, purpose, outcome FROM model_calls WHERE outcome = 'in_progress'",
        ),
      ),
    reply: (prompt) => {
      if (prompt.includes('E2E-LEARN')) {
        if (prompt.includes('Tool keep-belief result:')) return 'I recorded the decisions.'
        if (prompt.includes('Tool feedback-list result:')) {
          const ids = [
            ...prompt.matchAll(/([0-9a-f-]{36}) (?:accepted|dismissed) inbox\.mark_read/g),
          ].map((match) => match[1])
          return tool({
            tool: 'keep-belief',
            statement: BELIEF,
            reason: 'one acceptance and one dismissal',
            evidence: ids,
          })
        }
        return tool({ tool: 'feedback-list' })
      }
      if (prompt.includes('E2E-LATER'))
        return `${prompt.includes(BELIEF) ? 'I will ask before marking dismissed items read.' : 'No relevant decision.'}${actionFence(DISMISS_ITEM)}`
      return undefined
    },
  })
  try {
    const first = await launch(dir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-feedback')
      await expect(window.getByRole('heading', { name: 'Desk', level: 1 })).toBeVisible()
      // #217: an explicitly requested summary with no endpoint is calm, not an alert.
      const brief = window.getByRole('region', { name: 'Opening brief' })
      await brief.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(brief).toContainText('without a connection')
      seedProfile(dir, stub.url)
      stub.release()
      const accepted = await ask(window, 'E2E-APPROVE mark this item')
      const approve = accepted.getByRole('region', { name: 'Proposed action' })
      await approve.getByRole('button', { name: 'Approve' }).click()
      await expect(approve.getByText('Marked as read')).toBeVisible()
      await check(
        window,
        info,
        'launch-one-accepted',
        await approve.innerText().then((text) => text.includes('Marked as read')),
        true,
      )
      const dismissed = await ask(window, 'E2E-DISMISS leave this item')
      const dismiss = dismissed.getByRole('region', { name: 'Proposed action' })
      await dismiss.getByRole('button', { name: 'Dismiss' }).click()
      await expect(dismiss.getByText('Dismissed; nothing changed')).toBeVisible()
      await check(
        window,
        info,
        'launch-one-dismissed',
        await dismiss.innerText().then((text) => text.includes('Dismissed; nothing changed')),
        true,
      )
      const learn = await ask(window, 'E2E-LEARN review those decisions')
      await check(
        window,
        info,
        'launch-one-tool-result',
        await learn.locator('p').first().innerText(),
        'I recorded the decisions.',
      )
      await check(
        window,
        info,
        'launch-one-feedback',
        rows(dir, 'SELECT kind, item_id FROM feedback_events ORDER BY kind'),
        [
          { kind: 'accepted', item_id: APPROVE_ITEM },
          { kind: 'dismissed', item_id: DISMISS_ITEM },
        ],
      )
      const beliefs = rows(
        dir,
        "SELECT content, reason, evidence FROM memories WHERE kind = 'belief' AND status = 'active'",
      )
      const events = rows(dir, 'SELECT id FROM feedback_events')
      await check(
        window,
        info,
        'launch-one-belief-cites-events',
        {
          content: beliefs[0]?.content,
          reason: beliefs[0]?.reason,
          evidenceMatches:
            JSON.stringify(JSON.parse(String(beliefs[0]?.evidence)).sort()) ===
            JSON.stringify(events.map((row) => row.id).sort()),
        },
        { content: BELIEF, reason: 'one acceptance and one dismissal', evidenceMatches: true },
      )
    } finally {
      await first.close()
    }
    const second = await launch(dir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { name: 'Desk', level: 1 })).toBeVisible()
      await expect(window.getByRole('heading', { name: 'Opening brief' })).toBeVisible()
      const later = await ask(window, 'E2E-LATER what should happen?')
      await check(
        window,
        info,
        'launch-two-answer',
        await later.locator('p').first().innerText(),
        // The decided notice now follows the answer: the dismissal is not silently ignored.
        'I will ask before marking dismissed items read. You already decided this action, so it was not proposed again.',
      )
      const names = await later.locator('ul li').allTextContents()
      await check(
        window,
        info,
        'launch-two-named-belief-source',
        names.filter((name) => name === BELIEF),
        [BELIEF],
      )
      await check(
        window,
        info,
        'launch-two-dismissed-action-not-proposed',
        await later.getByRole('region', { name: 'Proposed action' }).count(),
        0,
      )
      await check(
        window,
        info,
        'launch-two-dismissed-item-remains-unread',
        rows(dir, `SELECT read FROM inbox_items WHERE id = '${DISMISS_ITEM}'`),
        [{ read: 0 }],
      )
      const ledger = rows(dir, 'SELECT id, endpoint, purpose, outcome FROM model_calls')
      const observedIds = beforeCalls
        .flat()
        .map((row) => row.id)
        .sort()
      await check(
        window,
        info,
        'ledger-before-every-observed-call',
        {
          requests: stub.calls.length,
          singleInProgressEach: beforeCalls.every((call) => call.length === 1),
          idsMatch:
            JSON.stringify(observedIds) === JSON.stringify(ledger.map((row) => row.id).sort()),
          allConfigured: beforeCalls
            .flat()
            .every((row) => row.endpoint === new URL(stub.url).origin),
        },
        {
          requests: ledger.length,
          singleInProgressEach: true,
          idsMatch: true,
          allConfigured: true,
        },
      )
      await check(
        window,
        info,
        'ledger-all-observed-calls-only-configured-endpoint',
        {
          asks: ledger.filter((row) => row.purpose === 'ask' && row.outcome === 'complete').length,
          hasUnattendedBrief: ledger.some((row) => row.purpose === 'brief'),
          allConfigured: ledger.every((row) => row.endpoint === new URL(stub.url).origin),
          knownPurposes: ledger.every((row) => row.purpose === 'ask' || row.purpose === 'brief'),
        },
        { asks: 6, hasUnattendedBrief: false, allConfigured: true, knownPurposes: true },
      )
    } finally {
      await second.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(dir)
  }
})
