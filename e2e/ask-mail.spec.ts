// #260 packaged: a reply proposed from the fence is copied from the approved
// card, never handed to a mail client, and a file retires the thread locally.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, seedProfile, startModelStub, withoutCarriedEvidence } from './ask-helpers'
import type { RendererGlobal } from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const THREAD_ID = 'mail-thread:North contract'
const SENTINEL = 'PACKAGED-BODY-SENTINEL-DO-NOT-STORE'
const REPLY_BODY = [
  'Here is the plan for Tuesday.',
  'We will review the North contract line by line, confirm the delivery dates with Priya, and send the signed copy back.'.repeat(
    6,
  ),
].join(' ')
const fence = (payload: object): string =>
  `\n\n\`\`\`nexuus-action\n${JSON.stringify(payload)}\n\`\`\``
const eml = [
  'From: Priya Sharma <priya@example.com>',
  'To: kanit@example.com',
  'Subject: North contract',
  'Message-ID: <packaged-1@example.com>',
  'Date: Wed, 11 Nov 2026 12:00:00 GMT',
  '',
  SENTINEL,
].join('\r\n')

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('packaged mail actions: a reply is copied and pasted, never handed off, and a file retires the thread', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const mailFolder = mkdtempSync(join(tmpdir(), 'nexuus-ask-mail-'))
  writeFileSync(join(mailFolder, 'one.eml'), eml)
  const stub = await startModelStub({
    reply: (prompt) => {
      // The prior ask is carried as evidence: match the current question only.
      const asked = withoutCarriedEvidence(prompt)
      if (asked.includes('E2E-MAIL-REPLY'))
        return `Preparing the reply.${fence({ action: 'mail.reply', params: { itemId: THREAD_ID, body: REPLY_BODY } })}`
      if (asked.includes('E2E-MAIL-FILE'))
        return `Filing the thread.${fence({ action: 'mail.file', params: { itemId: THREAD_ID } })}`
      return undefined
    },
  })
  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-mail-actions')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    } finally {
      await first.close()
    }
    // Opt this profile into automatic AI so the opening brief makes its model call.
    seedProfile(userDataDir, stub.url, { backgroundAi: true })

    const app = await launch(userDataDir)
    let shellCalls: string[] = []
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      // Record every shell hand-off (any call is a failure below) and grant
      // clipboard permissions so the renderer can read back what Copy wrote.
      await app.evaluate(({ shell, session }) => {
        const globals = globalThis as unknown as { __shellCalls?: string[] }
        globals.__shellCalls = []
        const patched = shell as unknown as {
          openExternal: (url: string) => Promise<void>
          showItemInFolder: (path: string) => void
          openPath: (path: string) => Promise<string>
        }
        patched.openExternal = async (url) => {
          globals.__shellCalls?.push(`openExternal:${url}`)
        }
        patched.showItemInFolder = (path) => {
          globals.__shellCalls?.push(`showItemInFolder:${path}`)
        }
        patched.openPath = async (path) => {
          globals.__shellCalls?.push(`openPath:${path}`)
          return ''
        }
        const ses = session.defaultSession
        ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(true))
        ses.setPermissionCheckHandler(() => true)
      })
      const envelope = await window.evaluate(async (folder) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        return desk.setMailFolder({ path: folder })
      }, mailFolder)
      expect(envelope.ok).toBe(true)
      await window.getByRole('button', { name: 'Inbox', exact: true }).click()
      await expect(window.getByRole('heading', { name: 'North contract' })).toBeVisible()
      await window.getByRole('button', { name: 'Desk', exact: true }).click()

      const input = window.getByLabel('Ask a question')
      const askButton = window.getByRole('button', { name: 'Ask' })
      const clipboardText = () =>
        window.evaluate(async () =>
          (
            navigator as unknown as { clipboard: { readText: () => Promise<string> } }
          ).clipboard.readText(),
        )
      await input.fill('E2E-MAIL-REPLY please prepare a reply')
      await askButton.click()
      const replyCard = window.getByRole('region', { name: 'Proposed action' }).last()
      await expect(replyCard).toContainText('Prepare a reply')
      await expect(replyCard).toContainText('North contract')
      // The card shows what main resolved: the real recipient and the Re: subject.
      await expect(replyCard).toContainText('To: Priya Sharma <priya@example.com>')
      await expect(replyCard).toContainText('Subject: Re: North contract')
      await expect(replyCard).toContainText(REPLY_BODY.slice(0, 60))
      // No Copy buttons before approval.
      await expect(replyCard.getByRole('button', { name: 'Copy subject' })).toHaveCount(0)
      await expect(replyCard.getByRole('button', { name: 'Copy reply' })).toHaveCount(0)

      // Real render at the minimum window and at the default size.
      for (const [width, height, name] of [
        [900, 600, 'mail-card-900x600.png'],
        [1280, 800, 'mail-card-1280x800.png'],
      ] as const) {
        await app.evaluate(
          ({ BrowserWindow }, size) =>
            BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height),
          { width, height },
        )
        await replyCard.scrollIntoViewIfNeeded()
        const shot = testInfo.outputPath(name)
        await window.screenshot({ path: shot })
        await testInfo.attach(name, { path: shot, contentType: 'image/png' })
      }

      await replyCard.getByRole('button', { name: 'Approve' }).click()
      await expect(replyCard.getByText('Reply ready to copy')).toBeVisible()
      // The full body is on the executed card, not the 400 character preview.
      await expect(replyCard).toContainText(REPLY_BODY)

      await replyCard.getByRole('button', { name: 'Copy subject' }).click()
      await expect(replyCard.getByRole('button', { name: 'Copy subject' })).toContainText('Copied')
      expect(await clipboardText()).toBe('Re: North contract')

      await replyCard.getByRole('button', { name: 'Copy reply' }).click()
      await expect(replyCard.getByRole('button', { name: 'Copy reply' })).toContainText('Copied')
      expect(await clipboardText()).toBe(REPLY_BODY)

      await input.fill('E2E-MAIL-FILE please file this thread')
      await askButton.click()
      const fileCard = window.getByRole('region', { name: 'Proposed action' }).last()
      await expect(fileCard).toContainText('File a thread as handled')
      await expect(fileCard).toContainText('The item leaves your inbox and will not come back.')
      await fileCard.getByRole('button', { name: 'Approve' }).click()
      await expect(fileCard.getByText('Filed as handled')).toBeVisible()

      shellCalls = await app.evaluate(
        () => (globalThis as unknown as { __shellCalls?: string[] }).__shellCalls ?? [],
      )
      await window.getByRole('button', { name: 'Inbox', exact: true }).click()
      await expect(window.getByRole('heading', { name: 'North contract' })).toHaveCount(0)
    } finally {
      await app.close()
    }

    // Never asked the operating system to open anything, and wrote no draft file.
    expect(shellCalls).toEqual([])
    expect(existsSync(join(userDataDir, 'data', 'drafts'))).toBe(false)

    const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    try {
      expect(db.prepare('SELECT thread FROM mail_handled_threads').all()).toEqual([
        { thread: 'North contract' },
      ])
      expect(db.prepare('SELECT id FROM inbox_items WHERE id = ?').all(THREAD_ID)).toHaveLength(0)
      // The mail body is never read: its sentinel is in no inbox row, model call
      // text, feedback target, handled marker or receipt.
      const sweeps: [string, number][] = [
        [
          'SELECT COUNT(*) AS n FROM inbox_items WHERE id LIKE ? OR title LIKE ? OR body LIKE ? OR source LIKE ?',
          4,
        ],
        [
          'SELECT COUNT(*) AS n FROM model_calls WHERE request_text LIKE ? OR response_text LIKE ?',
          2,
        ],
        ['SELECT COUNT(*) AS n FROM feedback_events WHERE item_id LIKE ?', 1],
        ['SELECT COUNT(*) AS n FROM mail_handled_threads WHERE thread LIKE ?', 1],
        ['SELECT COUNT(*) AS n FROM action_receipts WHERE item_id LIKE ?', 1],
      ]
      for (const [sql, params] of sweeps) {
        const row = db
          .prepare(sql)
          .get(...Array.from({ length: params }, () => `%${SENTINEL}%`)) as { n: number }
        expect(row.n, sql).toBe(0)
      }
      const origin = new URL(stub.url).origin
      const calls = db
        .prepare(
          "SELECT purpose, outcome FROM model_calls WHERE endpoint = ? AND purpose = 'ask' ORDER BY started_at",
        )
        .all(origin)
      expect(calls).toEqual([
        { purpose: 'ask', outcome: 'complete' },
        { purpose: 'ask', outcome: 'complete' },
      ])
      const purposes = db
        .prepare('SELECT DISTINCT purpose FROM model_calls WHERE endpoint = ?')
        .all(origin)
        .map((row) => (row as { purpose: string }).purpose)
        .sort()
      expect(purposes).toEqual(['ask', 'brief'])
    } finally {
      db.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
    rmSync(mailFolder, { recursive: true, force: true })
  }
})
