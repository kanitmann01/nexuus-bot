// Statement 8, proven in the packaged app: an update shows its new version and
// what changed, the updater selects and verifies it, and rollback selects the
// previous working version shown by the panel.
//
// What is real: the packaged Electron app (launched from a throwaway copy), the
// HTTPS stub feed with two versions, electron-updater's check, download and
// sha512 verification, the updater service's channel/rollback feed pinning, the
// SQLite last-known-good marker, the UpdatePanel UI and its IPC path.
// What is stubbed: only the final launch step of an install (`quitAndInstall`).
// It is replaced from Playwright's main-process evaluate with a recorder that
// writes the version electron-updater selected, the installer path and its
// verified sha512, then returns. For the failure check it instead throws, to
// verify the typed UI error and the still-running version. The test closes the
// app and relaunches a prepared copy. No real NSIS installer runs.
import type { ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from '@playwright/test'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'
import { haveOpenssl, sha512 } from './update-feed-stub'
import {
  prepareVersionedApp,
  type StubFeed,
  startStubFeed,
  type VersionedApp,
} from './update-fixtures'

const CURRENT = '2.0.0'
const NEXT = '2.0.1'
const CURRENT_NOTES = 'What changed in 2.0.0:\n- The rollback target release'
const NEXT_NOTES =
  'What changed in 2.0.1:\n- The update panel shows the new version and the diff\n- Rollback restores the previous working version'
const NEXT_ARTIFACT = {
  name: 'Nexuus-Setup-2.0.1.exe',
  bytes: Buffer.from('update artifact 2.0.1'),
}
const CURRENT_ARTIFACT = {
  name: 'Nexuus-Setup-2.0.0.exe',
  bytes: Buffer.from('previous artifact 2.0.0'),
}

interface Step {
  readonly step: string
  readonly expected: unknown
  readonly actual: unknown
  readonly ok: boolean
}

interface Statement8Log {
  readonly statement: number
  readonly platform: string
  readonly arch: string
  readonly recordedAt: string
  readonly versions: { readonly current: string; readonly next: string }
  readonly real: readonly string[]
  readonly stubbed: readonly string[]
  readonly steps: readonly Step[]
  readonly feedRequests: readonly string[]
  readonly installs: readonly unknown[]
}

const enterDesk = async (window: Page): Promise<void> => {
  const heading = window.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText(/^(Arrival|Desk)$/)
  if ((await heading.textContent()) === 'Arrival') {
    await window.getByLabel('AI key').fill('sk-e2e-statement-8')
    await window.getByRole('button', { name: 'Enter the desk' }).click()
  }
  await expect(heading).toHaveText('Desk')
}

const openUpdatePanel = async (window: Page) => {
  await window.getByRole('button', { name: 'Settings', exact: true }).click()
  const panel = window.getByRole('region', { name: 'Updates' })
  await expect(panel).toBeVisible()
  return panel
}

const closeQuietly = async (app: ElectronApplication, child: ChildProcess): Promise<void> => {
  try {
    await app.close()
  } catch {
    // The app is already closed.
  }
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((exited) => child.once('exit', () => exited()))
  }
}

const shownVersion = async (panel: Locator): Promise<string | null> => {
  const text = await panel
    .getByText(/^Version /)
    .first()
    .textContent()
  return text?.replace('Version ', '') ?? null
}

const readMarker = (
  path: string,
): { requestedVersion: string; installerSha512: string; installerPath: string } | null =>
  existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as {
        requestedVersion: string
        installerSha512: string
        installerPath: string
      })
    : null

/**
 * Replaces only `autoUpdater.quitAndInstall`. It records what electron-updater
 * actually selected (version, installer path, verified sha512) and returns, so
 * no installer is spawned. Reached through the app's real main process, not a
 * production test seam.
 */
const stubFinalLaunch = async (app: ElectronApplication, markerPath: string): Promise<void> => {
  await app.evaluate((_electron, markerPath) => {
    const main = process.mainModule
    if (!main) throw new Error('main module is unavailable')
    const path = main.require('node:path') as typeof import('node:path')
    const fs = main.require('node:fs') as typeof import('node:fs')
    const updaterModule = main.require(
      path.join(process.resourcesPath, 'app.asar', 'node_modules', 'electron-updater'),
    ) as {
      autoUpdater: {
        disableDifferentialDownload: boolean
        disableWebInstaller: boolean
        quitAndInstall: () => void
        updateInfoAndProvider?: { info?: { version?: string } }
        installerPath?: string | null
        downloadedUpdateHelper?: { downloadedFileInfo?: { sha512?: string } }
      }
    }
    const updater = updaterModule.autoUpdater
    // The loopback server has no range/blockmap support; the full download is enough.
    updater.disableDifferentialDownload = true
    updater.disableWebInstaller = true
    updater.quitAndInstall = () => {
      fs.writeFileSync(
        markerPath,
        `${JSON.stringify(
          {
            requestedVersion: updater.updateInfoAndProvider?.info?.version ?? null,
            installerPath: updater.installerPath ?? null,
            installerSha512: updater.downloadedUpdateHelper?.downloadedFileInfo?.sha512 ?? null,
          },
          null,
          2,
        )}\n`,
      )
      // No installer is launched; the test closes the app normally after this.
    }
  }, markerPath)
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('statement 8: an update shows its diff, the updater selects and verifies it, and rollback selects the previous version', async ({}, testInfo) => {
  test.skip(
    process.platform !== 'win32',
    'The install + rollback proof needs Windows: macOS unsigned installs are refused (D22) and Linux is out of scope (AGENTS.md).',
  )
  test.skip(!haveOpenssl, 'openssl is not available')
  const steps: Step[] = []
  const assert = (step: string, expected: unknown, actual: unknown): void => {
    steps.push({ step, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) })
  }
  const installs: unknown[] = []
  const launched: { app: ElectronApplication; child: ChildProcess }[] = []
  let userDataDir = makeUserDataDir()
  // Each launch gets a profile copied from the previous one, so exactly one
  // Electron instance ever opens a profile and it can be removed after close.
  const rotateProfile = (): void => {
    const next = makeUserDataDir()
    cpSync(userDataDir, next, { recursive: true })
    try {
      removeUserDataDir(userDataDir)
    } catch {
      // A locked profile is OS temp, not a proof failure.
    }
    userDataDir = next
  }
  // electron-updater's cache is LOCALAPPDATA/<updaterCacheDirName>, outside the
  // profile. Point it at a temp dir so the fake pending installer never lands in
  // the real updater cache (a later real launch could try to install it).
  const updaterCacheDir = mkdtempSync(join(tmpdir(), 'nexuus-updater-cache-'))
  let versioned: VersionedApp | undefined
  let feed: StubFeed | undefined
  try {
    const prepared = await prepareVersionedApp([CURRENT, NEXT])
    versioned = prepared
    const stubFeed = await startStubFeed(
      {
        version: NEXT,
        releaseNotes: NEXT_NOTES,
        artifactName: NEXT_ARTIFACT.name,
        artifact: NEXT_ARTIFACT.bytes,
      },
      {
        version: CURRENT,
        releaseNotes: CURRENT_NOTES,
        artifactName: CURRENT_ARTIFACT.name,
        artifact: CURRENT_ARTIFACT.bytes,
      },
    )
    feed = stubFeed
    const launch = async (version: string) => {
      prepared.activateVersion(version)
      const app = await electron.launch({
        executablePath: prepared.executable,
        args: [`--user-data-dir=${userDataDir}`, '--ignore-certificate-errors'],
        env: {
          ...process.env,
          NEXUUS_UPDATE_FEED_URL: stubFeed.url,
          LOCALAPPDATA: updaterCacheDir,
        },
      })
      const child = app.process()
      launched.push({ app, child })
      const window = await app.firstWindow()
      await enterDesk(window)
      return { app, child, window, panel: await openUpdatePanel(window) }
    }

    // --- Run the current version, see the update and its diff, then "install" it.
    const first = await launch(CURRENT)
    await expect(first.panel.getByText(`Version ${CURRENT}`)).toBeVisible()
    assert('current version in the panel', CURRENT, await shownVersion(first.panel))
    assert(
      'no rollback offered before any update',
      0,
      await first.panel.getByRole('button', { name: /^Roll back to / }).count(),
    )

    await first.panel.getByRole('button', { name: 'Check for updates' }).click()
    await expect(first.panel).toHaveAttribute('data-update-state', 'available')
    await expect(first.panel.getByText(`New version ${NEXT}`)).toBeVisible()
    for (const line of NEXT_NOTES.split('\n')) {
      await expect(first.panel.getByText(line)).toBeVisible()
    }
    assert(
      'feed offered the new version',
      NEXT,
      (await first.panel.getByText(/^New version /).textContent())?.replace('New version ', ''),
    )
    assert(
      'panel shows what changed',
      true,
      await first.panel.getByText(NEXT_NOTES.split('\n')[1] ?? '').isVisible(),
    )
    const availableShot = testInfo.outputPath('statement-8-update-available.png')
    await first.panel.screenshot({ path: availableShot })
    await testInfo.attach('statement-8-update-available.png', {
      path: availableShot,
      contentType: 'image/png',
    })

    const firstMarker = testInfo.outputPath('statement-8-install-next.json')
    await stubFinalLaunch(first.app, firstMarker)
    await first.panel.getByRole('button', { name: 'Download' }).click()
    await expect(first.panel.getByText(`Update ${NEXT} downloaded.`)).toBeVisible()
    await first.panel
      .getByRole('button', { name: 'Install and restart' })
      .click({ timeout: 5_000 })
      .catch(() => {})
    await expect.poll(() => readMarker(firstMarker), { timeout: 15_000 }).not.toBeNull()
    const firstInstall = readMarker(firstMarker)
    installs.push(firstInstall)
    assert(
      'electron-updater selected the new version to install',
      NEXT,
      firstInstall?.requestedVersion,
    )
    assert(
      'the installer electron-updater verified is the served artifact',
      sha512(NEXT_ARTIFACT.bytes),
      firstInstall?.installerSha512,
    )
    await closeQuietly(first.app, first.child)
    rotateProfile()

    // --- Relaunch the prepared NEXT copy: the panel shows it and offers rollback.
    // This is a relaunch of a prepared copy, not the installer's own launch.
    const second = await launch(NEXT)
    await expect(second.panel.getByText(`Version ${NEXT}`)).toBeVisible()
    assert(
      `relaunched prepared ${NEXT} copy reports the new version (installer launch stubbed)`,
      NEXT,
      await shownVersion(second.panel),
    )
    await expect(second.panel.getByText(`Previous version ${CURRENT} is available.`)).toBeVisible()
    await expect(
      second.panel.getByRole('button', { name: `Roll back to ${CURRENT}` }),
    ).toBeEnabled()
    assert(
      'rollback is offered to the previous working version',
      CURRENT,
      (await second.panel.getByRole('button', { name: /^Roll back to / }).textContent())?.replace(
        'Roll back to ',
        '',
      ),
    )
    assert(
      'no forward switch after an update',
      0,
      await second.panel.getByRole('button', { name: `Roll back to ${NEXT}` }).count(),
    )

    // A synchronous install-launch failure must propagate through IPC while the
    // same B process remains alive. No prepared version is swapped at this point.
    const secondPid = second.child.pid
    await second.app.evaluate(() => {
      const main = process.mainModule
      if (!main) throw new Error('main module is unavailable')
      const path = main.require('node:path') as typeof import('node:path')
      const { autoUpdater } = main.require(
        path.join(process.resourcesPath, 'app.asar', 'node_modules', 'electron-updater'),
      ) as { autoUpdater: { quitAndInstall: () => void } }
      autoUpdater.quitAndInstall = () => {
        throw new Error('simulated installer launch failure')
      }
    })
    await second.panel.getByRole('button', { name: `Roll back to ${CURRENT}` }).click()
    const failure = second.panel.getByRole('alert')
    await expect(failure).toHaveAttribute('data-error-code', 'ROLLBACK_FAILED')
    await expect(second.panel.getByText(`Version ${NEXT}`)).toBeVisible()
    const runningVersion = await second.app.evaluate(({ app }) => app.getVersion())
    assert(
      'failed rollback surfaces a typed error',
      'ROLLBACK_FAILED',
      await failure.getAttribute('data-error-code'),
    )
    assert('failed rollback keeps the current main process alive', secondPid, second.child.pid)
    assert('failed rollback keeps the running version', NEXT, runningVersion)
    expect(second.child.exitCode).toBeNull()
    expect(second.child.signalCode).toBeNull()

    const secondMarker = testInfo.outputPath('statement-8-install-rollback.json')
    await stubFinalLaunch(second.app, secondMarker)
    await second.panel
      .getByRole('button', { name: `Roll back to ${CURRENT}` })
      .click({ timeout: 5_000 })
      .catch(() => {})
    await expect.poll(() => readMarker(secondMarker), { timeout: 15_000 }).not.toBeNull()
    const secondInstall = readMarker(secondMarker)
    installs.push(secondInstall)
    assert('rollback selected the previous version', CURRENT, secondInstall?.requestedVersion)
    assert(
      'rollback verified the previous release artifact',
      sha512(CURRENT_ARTIFACT.bytes),
      secondInstall?.installerSha512,
    )
    assert(
      `rollback requested the pinned /${CURRENT}/ feed path`,
      true,
      stubFeed.requests.includes(`/${CURRENT}/alpha.yml`),
    )
    await closeQuietly(second.app, second.child)
    rotateProfile()

    // --- Relaunch the prepared CURRENT copy: the panel shows the previous version.
    // Again this is a relaunch of a prepared copy, not the rollback installer's launch.
    const restored = await launch(CURRENT)
    await expect(restored.panel.getByText(`Version ${CURRENT}`)).toBeVisible()
    assert(
      `relaunched prepared ${CURRENT} copy reports the previous version (rollback installer launch stubbed)`,
      CURRENT,
      await shownVersion(restored.panel),
    )
    assert(
      'the marker is one-way: the rejected version is not a rollback target',
      0,
      await restored.panel.getByRole('button', { name: /^Roll back to / }).count(),
    )
    const restoredShot = testInfo.outputPath('statement-8-rollback-restored.png')
    await restored.panel.screenshot({ path: restoredShot })
    await testInfo.attach('statement-8-rollback-restored.png', {
      path: restoredShot,
      contentType: 'image/png',
    })
    await closeQuietly(restored.app, restored.child)

    assert(
      'the stub installer stayed in the isolated updater cache',
      true,
      [firstInstall, secondInstall].every((install) =>
        install?.installerPath?.startsWith(updaterCacheDir),
      ),
    )
    assert(
      'the feed only ever served metadata and artifacts over the HTTPS stub',
      true,
      stubFeed.requests.every((path) =>
        ['.yml', '.exe', '.blockmap'].some((suffix) => path.endsWith(suffix)),
      ),
    )
    expect(steps.filter((step) => !step.ok)).toEqual([])
  } finally {
    // Close anything still open first, so a failed assertion cannot hang the run
    // or leave the temp app copy locked.
    for (const { app, child } of launched.reverse()) {
      await closeQuietly(app, child)
    }
    const log: Statement8Log = {
      statement: 8,
      platform: process.platform,
      arch: process.arch,
      recordedAt: new Date().toISOString(),
      versions: { current: CURRENT, next: NEXT },
      real: [
        'packaged Electron app launched from a throwaway copy',
        'HTTPS stub feed with two versions and electron-updater check/download/sha512',
        'updater rollback feed pinning, allowDowngrade and the SQLite last-known-good marker',
        'UpdatePanel UI and its typed IPC path',
      ],
      stubbed: [
        'quitAndInstall (the final launch of the installer): throws for the failure check, then is recorded instead; the test closed the app and relaunched the prepared copy of the selected version',
        'no NSIS installer ran and no installed app was touched',
      ],
      steps,
      feedRequests: feed?.requests ?? [],
      installs,
    }
    const logPath = testInfo.outputPath('statement-8.json')
    writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`)
    await testInfo.attach('statement-8.json', { path: logPath, contentType: 'application/json' })
    await versioned?.cleanup()
    await feed?.close()
    try {
      removeUserDataDir(userDataDir)
    } catch {
      // A locked profile is OS temp, not a proof failure.
    }
    rmSync(updaterCacheDir, { recursive: true, force: true })
  }
})
