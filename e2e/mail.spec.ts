// The mail surface, proven in the packaged app: Connect opens Power Automate's
// sign-in and then the import page (both allow-listed, never a real browser in
// the test), writes the flow package, and the first sample mail is filed into
// the Inbox through the real folder watch. The body sentinel proves the file's
// body never reaches the app, and Mark handled retires the line through the
// real mail store. Screenshots and a JSON assertion record are attached.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, type RendererGlobal } from './brief-fixtures'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const BODY_SENTINEL = 'PACKAGED-BODY-SENTINEL-DO-NOT-STORE'
const SIGN_IN = 'https://make.powerautomate.com/'
const IMPORT = 'https://make.powerautomate.com/import'

const eml = [
  'From: Priya Sharma <priya@example.com>',
  'To: kanit@example.com',
  'Subject: North contract',
  'Message-ID: <packaged-1@example.com>',
  'Date: Wed, 11 Nov 2026 12:00:00 GMT',
  '',
  BODY_SENTINEL,
].join('\r\n')

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('mail: Connect sets up the flow, then the first sample mail is filed and handled', async ({}, testInfo) => {
  const userData = makeUserDataDir()
  const mailFolder = mkdtempSync(join(tmpdir(), 'nexuus-mail-e2e-'))
  const downloads = mkdtempSync(join(tmpdir(), 'nexuus-mail-downloads-'))
  writeFileSync(join(mailFolder, 'one.eml'), eml)
  const app = await launch(userData)
  try {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    // A fresh profile opens on Arrival; a fake key is enough to reach the desk.
    await window.getByLabel('AI key').fill('sk-e2e-mail')
    await window.getByRole('button', { name: 'Enter the desk' }).click()
    await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

    // The browser and Explorer are the only side effects stubbed: the real
    // mail service still calls them, and the URLs it passes are recorded.
    await app.evaluate(
      ({ app: electronApp, shell }, { downloadDir }) => {
        const globals = globalThis as unknown as { __mailOpened?: string[] }
        globals.__mailOpened = []
        const patchedShell = shell as unknown as {
          openExternal: (url: string) => Promise<void>
          showItemInFolder: (path: string) => void
        }
        patchedShell.openExternal = async (url) => {
          globals.__mailOpened?.push(url)
        }
        patchedShell.showItemInFolder = () => {}
        const original = electronApp.getPath.bind(electronApp)
        ;(electronApp as unknown as { getPath: (name: string) => string }).getPath = (name) =>
          name === 'downloads' ? downloadDir : original(name as Parameters<typeof original>[0])
      },
      { downloadDir: downloads },
    )

    await window.getByRole('button', { name: 'Settings' }).click()
    const settingsShot = testInfo.outputPath('mail-settings.png')
    await window.screenshot({ path: settingsShot })
    await testInfo.attach('mail-settings.png', { path: settingsShot, contentType: 'image/png' })
    // Exact: the endpoint editor's "Test connection" button also matches the
    // substring "Connect", and a strict-mode violation would fail the spec.
    await window.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(
      window.getByText(/The flow package was written to Downloads and its folder was opened/),
    ).toBeVisible()
    const opened = await app.evaluate(
      () => (globalThis as unknown as { __mailOpened?: string[] }).__mailOpened ?? [],
    )
    expect(opened).toEqual([SIGN_IN, IMPORT])
    const packagePath = join(downloads, 'nexuus-mail-flow.zip')
    expect(existsSync(packagePath)).toBe(true)
    const packageEntries = readFileSync(packagePath).subarray(0, 2).toString('utf8')
    expect(packageEntries).toBe('PK')

    const envelope = await window.evaluate(async (folder) => {
      const desk = (globalThis as RendererGlobal).desk
      if (!desk) throw new Error('window.desk is not exposed by the preload script')
      return desk.setMailFolder({ path: folder })
    }, mailFolder)
    expect(envelope.ok).toBe(true)

    await window.getByRole('button', { name: 'Inbox' }).click()
    const mailHeading = window.getByRole('heading', { name: 'North contract' })
    await expect(mailHeading).toBeVisible()
    await expect(window.getByText('Priya Sharma <priya@example.com> · 1 message')).toBeVisible()
    await expect(window.getByText(BODY_SENTINEL)).toHaveCount(0)
    const inboxTitle = await mailHeading.textContent()

    const screenshotPath = testInfo.outputPath('mail-inbox.png')
    await window.screenshot({ path: screenshotPath })
    await testInfo.attach('mail-inbox.png', { path: screenshotPath, contentType: 'image/png' })

    await window.getByRole('button', { name: 'Mark handled' }).click()
    await expect(window.getByText('North contract · unread')).toHaveCount(0)
    await expect(mailHeading).toHaveCount(0)

    const evidence = {
      recordedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      assertions: {
        connectBeforeFiling: true,
        folderWatched: mailFolder,
        setupUrls: opened,
        packageWritten: existsSync(packagePath),
        inboxTitle,
        itemRetiredAfterHandled: (await mailHeading.count()) === 0,
        inboxBodyLine: 'Priya Sharma <priya@example.com> · 1 message',
        bodySentinelVisible: await window.getByText(BODY_SENTINEL).count(),
        unreadAfterHandled: await window.getByText('North contract · unread').count(),
      },
    }
    const evidencePath = testInfo.outputPath('mail.json')
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
    await testInfo.attach('mail.json', { path: evidencePath, contentType: 'application/json' })
  } finally {
    await app.close()
    removeUserDataDir(userData)
    rmSync(mailFolder, { recursive: true, force: true })
    rmSync(downloads, { recursive: true, force: true })
  }
})
