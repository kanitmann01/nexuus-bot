import { writeFileSync } from 'node:fs'
import { _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { AI_KEY_SECRET_NAME } from '../src/shared/first-run'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'
import { inspectProcessTree, type ProcessTreeInspection } from './process-tree'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

/** Platforms whose process list is expected to be readable. */
const INSPECTABLE_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(['win32', 'darwin', 'linux'])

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
  readonly dataSource: {
    readonly path: string
    readonly isDefault: boolean
  }
  readonly python: {
    readonly inspected: boolean
    readonly found: boolean
    readonly processes: readonly string[]
    readonly error: string | null
  }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a packaged app arrives with only the two asks and no Python', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()

  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
      // A developer override must not point a fresh profile at a real workbook.
      env: { ...(process.env as Record<string, string>), NEXUUS_DATA_DIR: '' },
    })

    try {
      const window = await app.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      const arrival = window.getByRole('form', { name: 'Arrival' })

      // A fresh profile starts at Arrival, not at the desk.
      await expect(heading).toHaveText('Arrival')
      await expect(arrival).toBeVisible()
      const arrivalHeading = (await heading.textContent())?.trim() ?? ''

      // Ask one: the AI key.
      const keyInput = arrival.getByLabel('AI key')
      await expect(keyInput).toBeVisible()
      await expect(keyInput).toHaveAttribute('type', 'password')

      // Ask two: the data source, defaulting to the app folder on a fresh profile.
      await expect(arrival.getByText('Data source', { exact: true })).toBeVisible()
      await expect(arrival.getByRole('button', { name: 'Choose folder' })).toBeVisible()
      // The folder is inspected on arrival and the row says, in plain words,
      // what it found. A fresh profile has no workbook, and that is never a gate.
      await expect(arrival.getByText('No workbook in this folder yet.')).toBeVisible()
      await expect(arrival.getByRole('button', { name: 'Enter the desk' })).toBeEnabled()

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

      // The resolved data source the renderer was given, not a guessed path.
      const dataSource = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) {
          throw new Error('window.desk is not exposed by the preload script')
        }
        const envelope = await desk.getDataSource()
        if (!envelope.ok) {
          throw new Error(`data-source:get failed: ${envelope.error.code}`)
        }
        return envelope.data
      })
      expect(dataSource.isDefault).toBe(true)

      // The screenshot is the Arrival experience itself, before it is entered.
      const screenshotPath = testInfo.outputPath('arrival.png')
      await window.screenshot({ path: screenshotPath })
      await testInfo.attach('arrival.png', { path: screenshotPath, contentType: 'image/png' })

      // No Python: every process under the packaged executable must be the
      // app's own. A readable process list is required on the supported OSes;
      // only a genuinely unsupported platform is annotated instead of failed.
      const appPid = app.process().pid
      const inspection: ProcessTreeInspection =
        appPid === undefined
          ? { ok: false, reason: 'the launched app has no process id' }
          : inspectProcessTree(appPid)
      if (inspection.ok) {
        expect(inspection.python, 'the packaged app must not spawn Python').toEqual([])
      } else {
        const reason = `Could not inspect the app process tree: ${inspection.reason}`
        if (INSPECTABLE_PLATFORMS.has(process.platform)) {
          throw new Error(`${reason} (${process.platform} should support process inspection)`)
        }
        testInfo.annotations.push({ type: 'python-check', description: reason })
      }

      // A key is optional on first run: the desk is reachable without one and a
      // model call asks for it later.
      await arrival.getByRole('button', { name: 'Enter the desk' }).click()

      await expect(heading).toHaveText('Desk')

      // Skipping the key must leave the packaged secret store empty.
      const storedKey = await window.evaluate(async (secretName) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) {
          throw new Error('window.desk is not exposed by the preload script')
        }
        const envelope = await desk.hasSecret(secretName)
        if (!envelope.ok) {
          throw new Error(`secret:has failed: ${envelope.error.code}`)
        }
        return envelope.data.exists
      }, AI_KEY_SECRET_NAME)
      expect(storedKey, 'skipping the key must not write one').toBe(false)

      await expect(window.getByRole('navigation', { name: 'Desk navigation' })).toBeVisible()
      await expect(arrival).toHaveCount(0)
      const deskHeading = (await heading.textContent())?.trim() ?? ''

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
          arrivalHeading,
          ...counts,
          deskHeading,
        },
        dataSource: { path: dataSource.path, isDefault: dataSource.isDefault },
        python: {
          inspected: inspection.ok,
          found: inspection.ok && inspection.python.length > 0,
          processes: inspection.ok ? inspection.python : [],
          error: inspection.ok ? null : inspection.reason,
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
