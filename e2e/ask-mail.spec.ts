// #260: the packaged app proposes a mail reply and a mail file from the
// model's nexuus-action fence. Approving the reply only shows the subject and
// body on the card to copy into Outlook: the app never opens a mail client,
// never writes a draft file, and never reads the mail body. Filing retires
// the thread locally behind its native confirmation.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, seedProfile, startModelStub, withoutCarriedEvidence } from './ask-helpers'
import type { RendererGlobal } from './brief-fixtures'
import { enterDesk } from './onboarding'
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
        return `Preparing the reply.${fence({
          action: 'mail.reply',
          params: { itemId: THREAD_ID, body: REPLY_BODY },
        })}`
      if (asked.includes('E2E-MAIL-FILE'))
        return `Filing the thread.${fence({ action: 'mail.file', params: { itemId: THREAD_ID } })}`
      return undefined
    },
  })
  try {
    // Launch 1: finish setup so the profile is ready; the inbox gets its starter items.
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-mail-actions')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    } finally {
      await first.close()
    }

    seedProfile(userDataDir, stub.url)

    // Launch 2: record every shell hand-off call, point mail at the temp folder, then ask twice.
    const app = await launch(userDataDir)
    let shellCalls: string[] = []
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      // The shell is patched only to record: any call here is a failure the
      // assertions below catch. Clipboard permissions are granted so the
      // renderer can read back what the Copy buttons wrote.
      await app.evaluate(({ shell, session }) => {
        const globals = globalThis as unknown as {
          __shellCalls?: string[]
        }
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

      // Real render: the long body wraps at the minimum window and at the default size.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(900, 600))
      await replyCard.scrollIntoViewIfNeeded()
      const minShot = testInfo.outputPath('mail-card-900x600.png')
      await window.screenshot({ path: minShot })
      await testInfo.attach('mail-card-900x600.png', { path: minShot, contentType: 'image/png' })
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setSize(1280, 800),
      )
      await replyCard.scrollIntoViewIfNeeded()
      const defaultShot = testInfo.outputPath('mail-card-1280x800.png')
      await window.screenshot({ path: defaultShot })
      await testInfo.attach('mail-card-1280x800.png', {
        path: defaultShot,
        contentType: 'image/png',
      })

      await replyCard.getByRole('button', { name: 'Approve' }).click()
      await expect(replyCard.getByText('Reply ready to copy')).toBeVisible()
      // The full body is on the executed card, not the 400 character preview.
      await expect(replyCard).toContainText(REPLY_BODY)

      await replyCard.getByRole('button', { name: 'Copy subject' }).click()
      await expect(replyCard.getByRole('button', { name: 'Copy subject' })).toContainText('Copied')
      const copiedSubject = await window.evaluate(async () =>
        (
          navigator as unknown as { clipboard: { readText: () => Promise<string> } }
        ).clipboard.readText(),
      )
      expect(copiedSubject).toBe('Re: North contract')

      await replyCard.getByRole('button', { name: 'Copy reply' }).click()
      await expect(replyCard.getByRole('button', { name: 'Copy reply' })).toContainText('Copied')
      const copiedBody = await window.evaluate(async () =>
        (
          navigator as unknown as { clipboard: { readText: () => Promise<string> } }
        ).clipboard.readText(),
      )
      expect(copiedBody).toBe(REPLY_BODY)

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

    // The app never asked the operating system to open anything, on any path.
    expect(shellCalls).toEqual([])
    // And no draft file was written anywhere under the data folder.
    expect(existsSync(join(userDataDir, 'data', 'drafts'))).toBe(false)

    const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    try {
      expect(db.prepare('SELECT thread FROM mail_handled_threads').all()).toEqual([
        { thread: 'North contract' },
      ])
      expect(db.prepare('SELECT id FROM inbox_items WHERE id = ?').all(THREAD_ID)).toHaveLength(0)
      // The mail body is never read: its sentinel is in no inbox row, no model
      // call text and no receipt.
      const sentinelCount = (sql: string, params = 1): number =>
        (
          db.prepare(sql).get(...Array.from({ length: params }, () => `%${SENTINEL}%`)) as {
            n: number
          }
        ).n
      expect(
        sentinelCount(
          'SELECT COUNT(*) AS n FROM inbox_items WHERE id LIKE ? OR title LIKE ? OR body LIKE ? OR source LIKE ?',
          4,
        ),
      ).toBe(0)
      expect(
        sentinelCount(
          'SELECT COUNT(*) AS n FROM model_calls WHERE request_text LIKE ? OR response_text LIKE ?',
          2,
        ),
      ).toBe(0)
      expect(sentinelCount('SELECT COUNT(*) AS n FROM action_receipts WHERE item_id LIKE ?')).toBe(
        0,
      )
      // The ledger is the egress evidence: two asks, both complete, and no new
      // purpose beyond the desk's own ask and brief calls.
      const calls = db
        .prepare(
          "SELECT purpose, outcome FROM model_calls WHERE endpoint = ? AND purpose = 'ask' ORDER BY started_at",
        )
        .all(new URL(stub.url).origin)
      expect(calls).toEqual([
        { purpose: 'ask', outcome: 'complete' },
        { purpose: 'ask', outcome: 'complete' },
      ])
      const purposes = db
        .prepare('SELECT DISTINCT purpose FROM model_calls WHERE endpoint = ?')
        .all(new URL(stub.url).origin)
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
