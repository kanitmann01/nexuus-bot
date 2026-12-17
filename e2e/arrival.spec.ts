import { writeFileSync } from 'node:fs'
import { _electron as electron, expect, test } from '@playwright/test'
import { dismissDeskTour, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'
import { inspectProcessTree, type ProcessTreeInspection } from './process-tree'

/** Platforms whose process list is expected to be readable. */
const INSPECTABLE_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(['win32', 'darwin', 'linux'])

/** What the first-run run proved, written next to the screenshot for CI. */
interface ArrivalEvidence {
  readonly recordedAt: string
  readonly appVersion: string
  readonly electronVersion: string
  readonly platform: string
  readonly arch: string
  readonly assertions: {
    readonly modalHeading: string
    readonly deskHeading: string
    readonly sampleBanner: boolean
    readonly modalAfterRelaunch: number
  }
  readonly python: {
    readonly inspected: boolean
    readonly found: boolean
    readonly processes: readonly string[]
    readonly error: string | null
  }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a packaged app sets up the desk once and does not ask again', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const launch = () =>
    electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
      // A developer override must not point a fresh profile at a real workbook.
      env: { ...(process.env as Record<string, string>), NEXUUS_DATA_DIR: '' },
    })

  try {
    const app = await launch()
    let python: ArrivalEvidence['python'] = {
      inspected: false,
      found: false,
      processes: [],
      error: 'not checked',
    }
    let runtime = { appVersion: 'unknown', electronVersion: 'unknown' }
    let modalHeading = ''
    let deskHeading = ''

    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      const dialog = window.getByRole('dialog')

      // A fresh profile opens setup before mounting the Desk.
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('heading', { level: 1 })).toHaveText('Set up your desk')
      modalHeading = (await dialog.getByRole('heading', { level: 1 }).textContent())?.trim() ?? ''

      await expect(window.getByRole('navigation', { name: 'Desk navigation' })).toHaveCount(0)
      await expect(dialog.getByRole('heading', { name: 'Your local desk' })).toBeVisible()
      const profileShot = testInfo.outputPath('local-profile.png')
      await window.screenshot({ path: profileShot })
      await testInfo.attach('local-profile.png', { path: profileShot, contentType: 'image/png' })
      await dialog.getByLabel('Desk name').fill('Fixture desk')
      await dialog.getByRole('button', { name: 'Continue on this device' }).click()
      // Keep the existing folder mechanism and offer the labelled sample.
      await expect(dialog.getByText('Workbook folder')).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Choose folder' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Use the sample desk' }).click()
      await dialog.getByRole('button', { name: 'Continue' }).click()

      // Then the optional AI connection, which can be left for later.
      await expect(dialog.getByRole('heading', { name: 'Your AI connection' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Set up later' }).click()

      // Mail and calendar can wait too; finishing opens the desk.
      await expect(dialog.getByRole('heading', { name: 'Mail and calendar' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Open my desk' }).click()

      await dismissDeskTour(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      deskHeading = (await window.getByRole('heading', { level: 1 }).textContent())?.trim() ?? ''
      // Sample data is never silent: one banner and a Sample chip. The setup
      // strip carries a longer sample sentence, so match the banner exactly.
      await expect(
        window.getByText('You are looking at sample data.', { exact: true }),
      ).toBeVisible()
      await expect(window.getByText('Sample', { exact: true }).first()).toBeVisible()

      const screenshotPath = testInfo.outputPath('arrival.png')
      await window.screenshot({ path: screenshotPath })
      await testInfo.attach('arrival.png', { path: screenshotPath, contentType: 'image/png' })

      const appPid = app.process().pid
      const inspection: ProcessTreeInspection =
        appPid === undefined
          ? { ok: false, reason: 'the launched app has no process id' }
          : inspectProcessTree(appPid)
      if (inspection.ok) {
        python = {
          inspected: true,
          found: inspection.python.length > 0,
          processes: inspection.python,
          error: null,
        }
        expect(inspection.python, 'the packaged app must not spawn Python').toEqual([])
      } else if (INSPECTABLE_PLATFORMS.has(process.platform)) {
        throw new Error(
          `Could not inspect the app process tree: ${inspection.reason} (${process.platform} should support process inspection)`,
        )
      } else {
        python = { inspected: false, found: false, processes: [], error: inspection.reason }
        testInfo.annotations.push({
          type: 'python-check',
          description: inspection.reason,
        })
      }

      runtime = await app.evaluate(({ app: electronApp }) => ({
        appVersion: electronApp.getVersion(),
        electronVersion: process.versions.electron ?? 'unknown',
      }))
    } finally {
      await app.close()
    }

    // The same profile again: completion persists, so the modal never returns.
    const relaunched = await launch()
    try {
      const window = await relaunched.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('dialog')).toHaveCount(0)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(
        window.getByText('You are looking at sample data.', { exact: true }),
      ).toBeVisible()

      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings' })
        .click()
      const profile = window.getByRole('region', { name: 'Local desk' })
      await expect(profile.getByLabel('Desk name')).toHaveValue('Fixture desk')
      await expect(profile.getByRole('checkbox', { name: 'Allow automatic AI' })).not.toBeChecked()
      const evidence: ArrivalEvidence = {
        recordedAt: new Date().toISOString(),
        appVersion: runtime.appVersion,
        electronVersion: runtime.electronVersion,
        platform: process.platform,
        arch: process.arch,
        assertions: {
          modalHeading,
          deskHeading,
          sampleBanner: true,
          modalAfterRelaunch: await window.getByRole('dialog').count(),
        },
        python,
      }

      const evidencePath = testInfo.outputPath('arrival.json')
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
      await testInfo.attach('arrival.json', { path: evidencePath, contentType: 'application/json' })
    } finally {
      await relaunched.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
