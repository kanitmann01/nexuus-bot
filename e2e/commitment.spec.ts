// #75: the agent proposes a commitment as a tool call, Kanit approves it in the
// real card, and the store keeps it across a relaunch. No manual to-do form.

import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import type { DeskApi } from '../src/shared/desk-api'
import { launch, seedProfile, startModelStub } from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

const TEXT = 'Send the invoice'
const tool = (body: object): string => `\n\`\`\`nexuus-tool\n${JSON.stringify(body)}\n\`\`\``

const events = (userDataDir: string): { kind: string; action: string }[] => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
  try {
    return db.prepare('SELECT kind, action FROM feedback_events ORDER BY created_at').all() as {
      kind: string
      action: string
    }[]
  } finally {
    db.close()
  }
}

const openCommitments = async (window: Page): Promise<string[]> =>
  window.evaluate(async () => {
    const desk = (globalThis as RendererGlobal).desk
    if (!desk) throw new Error('window.desk is not exposed by the preload script')
    const result = await desk.listCommitments()
    if (!result.ok) throw new Error(result.error.code)
    return result.data.map((row) => `${row.text}:${row.status}`)
  })

test('a proposed commitment is approved in the card and survives a relaunch', async () => {
  const userDataDir = makeUserDataDir()
  const stub = await startModelStub({
    reply: (prompt) => {
      if (!prompt.includes('E2E-COMMIT')) return undefined
      if (prompt.includes('Tool commitment-propose result:')) return 'Proposed it for you.'
      return tool({ tool: 'commitment-propose', proposal: { action: 'add', text: TEXT } })
    },
  })

  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      await enterDesk(window, 'sk-e2e-commitment')
      await expect(heading).toHaveText('Desk')
    } finally {
      await first.close()
    }
    seedProfile(userDataDir, stub.url)

    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await window.getByLabel('Ask a question').fill('E2E-COMMIT remember to send the invoice')
      await window.getByRole('button', { name: 'Ask' }).click()

      const card = window.getByRole('region', { name: 'Proposed action' })
      await expect(card).toBeVisible()
      await expect(card).toContainText('Add a commitment')
      await expect(card).toContainText(TEXT)
      // Nothing is applied before Kanit decides.
      expect(await openCommitments(window)).toEqual([])
      await card.getByRole('button', { name: 'Approve' }).click()
      await expect(card).toContainText('Commitment added')
      expect(await openCommitments(window)).toEqual([`${TEXT}:active`])
    } finally {
      await second.close()
    }

    // The decision is recorded against the proposal, for learning.
    expect(events(userDataDir)).toEqual([{ kind: 'accepted', action: 'commitment.add' }])

    const third = await launch(userDataDir)
    try {
      const window = await third.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      expect(await openCommitments(window)).toEqual([`${TEXT}:active`])
    } finally {
      await third.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
