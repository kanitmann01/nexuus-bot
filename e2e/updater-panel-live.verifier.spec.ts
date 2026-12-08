// Verifier test for #60: release notes and release date from a real (self-signed HTTPS) feed
// reach the packaged panel as inert text. Closes the "live-feed metadata through the packaged
// app" gap the PR admitted. The self-signed certificate is accepted only because the test launches
// the app with --ignore-certificate-errors; nothing in the product is changed.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

const haveOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

test('packaged panel shows feed release notes as text and the feed date; Not now survives a Settings remount', async () => {
  test.skip(!haveOpenssl, 'openssl is not available')
  const certDir = mkdtempSync(join(tmpdir(), 'nexuus-cert-'))
  const userDataDir = makeUserDataDir()
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      join(certDir, 'k.pem'),
      '-out',
      join(certDir, 'c.pem'),
    ],
    { stdio: 'ignore' },
  )
  const artifact = Buffer.from('artifact')
  const sha = createHash('sha512').update(artifact).digest('base64')
  const notes = '<img src=x onerror="window.__pwn=1"> release notes'
  const entry = (url: string) =>
    `  - url: ${url}\n    sha512: ${sha}\n    size: ${artifact.length}\n`
  const yml =
    `version: 9.9.9-alpha.1\nreleaseNotes: '${notes}'\nreleaseDate: 2026-12-08T10:00:00Z\nfiles:\n` +
    entry('Nexuus-arm64-mac.zip') +
    entry('Nexuus-mac.zip') +
    entry('Nexuus.exe') +
    entry('Nexuus.AppImage') +
    `path: Nexuus.AppImage\nsha512: ${sha}\n`
  const requested: string[] = []
  const server = createServer(
    { key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) },
    (req, res) => {
      requested.push(req.url ?? '')
      if (/\.yml(\?|$)/.test(req.url ?? '')) res.end(yml)
      else res.end(artifact)
    },
  )
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`, '--ignore-certificate-errors'],
      env: { ...process.env, NEXUUS_UPDATE_FEED_URL: `https://127.0.0.1:${port}/` },
    })
    try {
      const window = await app.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-verifier')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await window.getByRole('button', { name: 'Settings' }).click()
      const panel = window.getByRole('region', { name: 'Updates' })
      await expect(panel).toHaveAttribute('data-update-state', 'idle')
      expect(requested).toEqual([])
      await panel.getByRole('button', { name: 'Check for updates' }).click()
      await expect(panel).toHaveAttribute('data-update-state', 'available')
      await expect(panel.getByText('New version 9.9.9-alpha.1')).toBeVisible()
      await expect(panel.getByText(notes)).toBeVisible()
      expect(await panel.locator('img, script').count()).toBe(0)
      expect(await window.evaluate(() => (globalThis as { __pwn?: number }).__pwn)).toBeUndefined()
      await expect(panel.locator('time')).toHaveAttribute('datetime', '2026-12-08T10:00:00.000Z')
      // Not now hides the offer for the session without any further request.
      const before = requested.length
      await panel.getByRole('button', { name: 'Not now' }).click()
      await expect(panel.getByRole('button', { name: 'Download' })).toHaveCount(0)
      await window.getByRole('button', { name: 'Inbox' }).click()
      await window.getByRole('button', { name: 'Settings' }).click()
      await expect(panel.getByText('Version', { exact: false }).first()).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Download' })).toHaveCount(0)
      expect(requested.length).toBe(before)
    } finally {
      await app.close()
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
    removeUserDataDir(userDataDir)
    rmSync(certDir, { recursive: true, force: true })
  }
})

const downloadTestName =
  process.platform === 'darwin'
    ? 'packaged panel downloads through the real engine and macOS install is refused in main'
    : '[skipped: macOS only] packaged panel downloads through the real engine and install is refused in main'

test(downloadTestName, async () => {
  test.skip(process.platform !== 'darwin', 'download + refusal verified on macOS only')
  test.skip(!haveOpenssl, 'openssl is not available')
  const certDir = mkdtempSync(join(tmpdir(), 'nexuus-cert-'))
  const userDataDir = makeUserDataDir()
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      join(certDir, 'k.pem'),
      '-out',
      join(certDir, 'c.pem'),
    ],
    { stdio: 'ignore' },
  )
  const artifact = Buffer.from('artifact')
  const sha = createHash('sha512').update(artifact).digest('base64')
  const notes = '<img src=x onerror="window.__pwn=1"> release notes'
  const entry = (url: string) =>
    `  - url: ${url}\n    sha512: ${sha}\n    size: ${artifact.length}\n`
  const yml =
    `version: 9.9.9-alpha.1\nreleaseNotes: '${notes}'\nreleaseDate: 2026-12-08T10:00:00Z\nfiles:\n` +
    entry('Nexuus-arm64-mac.zip') +
    entry('Nexuus-mac.zip') +
    entry('Nexuus.exe') +
    entry('Nexuus.AppImage') +
    `path: Nexuus.AppImage\nsha512: ${sha}\n`
  const requested: string[] = []
  const server = createServer(
    { key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) },
    (req, res) => {
      requested.push(req.url ?? '')
      if (/\.yml(\?|$)/.test(req.url ?? '')) res.end(yml)
      else res.end(artifact)
    },
  )
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`, '--ignore-certificate-errors'],
      env: { ...process.env, NEXUUS_UPDATE_FEED_URL: `https://127.0.0.1:${port}/` },
    })
    try {
      const window = await app.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-verifier')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await window.getByRole('button', { name: 'Settings' }).click()
      const panel = window.getByRole('region', { name: 'Updates' })
      await expect(panel).toHaveAttribute('data-update-state', 'idle')
      expect(requested).toEqual([])
      await panel.getByRole('button', { name: 'Check for updates' }).click()
      await expect(panel).toHaveAttribute('data-update-state', 'available')
      // Download through the real engine, then exercise the D22 install refusal in main (darwin only:
      // elsewhere pressing install would really quit the app).
      await panel.getByRole('button', { name: 'Download' }).click()
      await expect(panel).toHaveAttribute('data-update-state', 'downloaded')
      await expect(panel.getByRole('button', { name: 'Check for updates' })).toHaveCount(0)
      // D17 in the packaged app: a direct check while downloaded changes nothing and asks nobody.
      const requestsBefore = requested.length
      const recheck = await window.evaluate(() =>
        (
          globalThis as unknown as { desk: { checkForUpdate(): Promise<unknown> } }
        ).desk.checkForUpdate(),
      )
      expect(recheck).toMatchObject({
        ok: true,
        data: { status: 'downloaded', version: '9.9.9-alpha.1' },
      })
      expect(requested.length).toBe(requestsBefore)
      if (process.platform === 'darwin') {
        await expect(panel.getByRole('button', { name: 'Install and restart' })).toBeDisabled()
        const refused = await window.evaluate(() =>
          (
            globalThis as unknown as { desk: { installUpdate(): Promise<unknown> } }
          ).desk.installUpdate(),
        )
        expect(refused).toEqual({
          ok: false,
          error: {
            code: 'UPDATE_INSTALL_UNSUPPORTED',
            message: 'Installing updates is not supported on this build yet.',
          },
        })
        // The app is still alive and the downloaded update is untouched.
        const state = await window.evaluate(() =>
          (
            globalThis as unknown as { desk: { getUpdateState(): Promise<unknown> } }
          ).desk.getUpdateState(),
        )
        expect(state).toMatchObject({
          ok: true,
          data: { status: 'downloaded', version: '9.9.9-alpha.1' },
        })
      } else {
        await expect(panel.getByRole('button', { name: 'Install and restart' })).toBeEnabled()
      }
    } finally {
      await app.close()
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
    removeUserDataDir(userDataDir)
    rmSync(certDir, { recursive: true, force: true })
  }
})
