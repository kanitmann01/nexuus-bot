import { writeFileSync } from 'node:fs'
import { _electron as electron, expect, test } from '@playwright/test'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'
import { pythonProcessesUnder } from './process-tree'

/** What the arrival run proved, written next to the screenshot for CI. */
interface ArrivalEvidence {
  readonly recordedAt: string
  readonly appVersion: string
  readonly electronVersion: string
  readonly platform: string
  readonly arch: string
  readonly assertions: {
    readonly arrivalHeading: string
    readonly aiKeyInputs: number
    readonly dataSourceControls: number
    readonly formControls: number
    readonly buttons: number
    readonly links: number
    readonly deskHeading: string
  }
  readonly python: {
    readonly inspected: boolean
    readonly found: boolean
    readonly processes: readonly string[]
  }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a packaged app arrives with only the two asks and no Python', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()

  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })

    try {
      const window = await app.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      const arrival = window.getByRole('form', { name: 'Arrival' })

      // A fresh profile starts at Arrival, not at the desk.
      await expect(heading).toHaveText('Arrival')
      await expect(arrival).toBeVisible()

      // Ask one: the AI key.
      const keyInput = arrival.getByLabel('AI key')
      await expect(keyInput).toBeVisible()
      await expect(keyInput).toHaveAttribute('type', 'password')

      // Ask two: the data source, defaulting to the app folder on a fresh profile.
      await expect(arrival.getByText('Data source', { exact: true })).toBeVisible()
      await expect(arrival.getByRole('button', { name: 'Choose folder' })).toBeVisible()
      await expect(arrival.getByText('The default keeps everything in Nexuus.')).toBeVisible()

      // Nothing more: one field (the key), the source action, and the way in.
      await expect(arrival.locator('input, textarea, select')).toHaveCount(1)
      await expect(arrival.getByRole('button')).toHaveCount(2)
      await expect(arrival.getByRole('link')).toHaveCount(0)
      await expect(arrival.getByRole('heading')).toHaveCount(1)

      const counts = {
        aiKeyInputs: await keyInput.count(),
        dataSourceControls: await arrival.getByRole('button', { name: 'Choose folder' }).count(),
        formControls: await arrival.locator('input, textarea, select').count(),
        buttons: await arrival.getByRole('button').count(),
        links: await arrival.getByRole('link').count(),
      }

      // The screenshot is the Arrival experience itself, before it is entered.
      const screenshotPath = testInfo.outputPath('arrival.png')
      await window.screenshot({ path: screenshotPath })
      await testInfo.attach('arrival.png', { path: screenshotPath, contentType: 'image/png' })

      // No Python: every process under the packaged executable must be the
      // app's own. A platform that cannot list processes is annotated, not failed.
      const appPid = app.process().pid
      const pythonProcesses = appPid === undefined ? null : pythonProcessesUnder(appPid)
      if (pythonProcesses === null) {
        testInfo.annotations.push({
          type: 'python-check',
          description: 'The process tree could not be inspected on this platform.',
        })
      } else {
        expect(pythonProcesses, 'the packaged app must not spawn Python').toEqual([])
      }

      await keyInput.fill('sk-e2e-arrival')
      await arrival.getByRole('button', { name: 'Enter the desk' }).click()

      await expect(heading).toHaveText('Desk')
      await expect(window.getByRole('navigation', { name: 'Desk navigation' })).toBeVisible()
      await expect(arrival).toHaveCount(0)

      const runtime = await app.evaluate(({ app }) => ({
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron ?? 'unknown',
      }))

      const evidence: ArrivalEvidence = {
        recordedAt: new Date().toISOString(),
        appVersion: runtime.appVersion,
        electronVersion: runtime.electronVersion,
        platform: process.platform,
        arch: process.arch,
        assertions: {
          arrivalHeading: 'Arrival',
          ...counts,
          deskHeading: 'Desk',
        },
        python: {
          inspected: pythonProcesses !== null,
          found: pythonProcesses !== null && pythonProcesses.length > 0,
          processes: pythonProcesses ?? [],
        },
      }

      const evidencePath = testInfo.outputPath('arrival.json')
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
      await testInfo.attach('arrival.json', { path: evidencePath, contentType: 'application/json' })
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
