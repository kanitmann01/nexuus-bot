// #260: the packaged app proposes a mail reply and a mail file from the
// model's nexuus-action fence. The reply is saved as a draft and handed to the
// (patched) mail client; the file retires the thread locally. No real mail
// client or file manager is ever opened on the machine running the test.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, seedProfile, startModelStub, withoutCarriedEvidence } from './ask-helpers'
import type { RendererGlobal } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const THREAD_ID = 'mail-thread:North contract'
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
  'PACKAGED-BODY-SENTINEL-DO-NOT-STORE',
].join('\r\n')

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('packaged mail actions: a reply saves a draft and hands it off, and a file retires the thread', async ({}, testInfo) => {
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

    // Launch 2: patch the shell, point mail at the temp folder, then ask twice.
    const app = await launch(userDataDir)
    let opened: string[] = []
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      // The mail client and the file manager are the only side effects stubbed:
      // the real service still calls them, and the arguments are recorded.
      await app.evaluate(({ shell }) => {
        const globals = globalThis as unknown as {
          __mailOpened?: string[]
          __mailRevealed?: string[]
        }
        globals.__mailOpened = []
        globals.__mailRevealed = []
        const patched = shell as unknown as {
          openExternal: (url: string) => Promise<void>
          showItemInFolder: (path: string) => void
        }
        patched.openExternal = async (url) => {
          globals.__mailOpened?.push(url)
        }
        patched.showItemInFolder = (path) => {
          globals.__mailRevealed?.push(path)
        }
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
      await expect(replyCard.getByText('Reply draft opened in your mail app')).toBeVisible()

      await input.fill('E2E-MAIL-FILE please file this thread')
      await askButton.click()
      const fileCard = window.getByRole('region', { name: 'Proposed action' }).last()
      await expect(fileCard).toContainText('File a thread as handled')
      await expect(fileCard).toContainText('The item leaves your inbox and will not come back.')
      await fileCard.getByRole('button', { name: 'Approve' }).click()
      await expect(fileCard.getByText('Filed as handled')).toBeVisible()

      opened = await app.evaluate(
        () => (globalThis as unknown as { __mailOpened?: string[] }).__mailOpened ?? [],
      )
      await window.getByRole('button', { name: 'Inbox', exact: true }).click()
      await expect(window.getByRole('heading', { name: 'North contract' })).toHaveCount(0)
    } finally {
      await app.close()
    }

    // Committed-state evidence, read from the profile, not from the process.
    const draftsDir = join(userDataDir, 'data', 'drafts')
    const drafts = readdirSync(draftsDir).filter((name) => name.endsWith('.eml'))
    expect(drafts).toHaveLength(1)
    const draftText = readFileSync(join(draftsDir, drafts[0] as string), 'utf8')
    expect(draftText).toContain('To: priya@example.com\r\n')
    expect(draftText).toContain('Subject: Re: North contract\r\n')
    expect(draftText).toContain('In-Reply-To: <packaged-1@example.com>\r\n')
    expect(draftText).toContain('X-Unsent: 1\r\n')
    expect(opened).toHaveLength(1)
    const url = opened[0] as string
    expect(url.startsWith('mailto:priya%40example.com?')).toBe(true)
    expect(url.length).toBeLessThanOrEqual(2000)
    expect(decodeURIComponent(url.split('body=')[1] ?? '')).toBe(REPLY_BODY)

    const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    try {
      expect(db.prepare('SELECT thread FROM mail_handled_threads').all()).toEqual([
        { thread: 'North contract' },
      ])
      expect(db.prepare('SELECT id FROM inbox_items WHERE id = ?').all(THREAD_ID)).toHaveLength(0)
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
