import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

const CSV_HEADER = 'id,text,amount_cents,updated_at'

/** v1: three rows. */
const WORKBOOK_V1 = [
  CSV_HEADER,
  'inv-a,Keep row,1000,2026-03-01T00:00:00Z',
  'inv-b,Edit row,100,2026-03-01T00:00:00Z',
  'inv-c,Gone row,-4550,2026-03-01T00:00:00Z',
  '',
].join('\n')

/** v2: inv-b changed (+1.50), inv-c removed, inv-d added. */
const WORKBOOK_V2 = [
  CSV_HEADER,
  'inv-a,Keep row,1000,2026-03-01T00:00:00Z',
  'inv-b,Edit row,250,2026-03-02T00:00:00Z',
  'inv-d,New row,1250,2026-03-02T00:00:00Z',
  '',
].join('\n')

/** Launches the packaged app against one profile, so a relaunch reuses its data. */
const launch = (userDataDir: string): Promise<ElectronApplication> =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
  })

const briefRoot = (window: Page) => window.locator('[data-brief-state]')

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('the opening brief greets the desk unasked: first look, no baseline, then what changed', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()

  try {
    // Launch 1: a fresh install. Enter the key, land on the desk, no workbook yet.
    let dataSourcePath = ''
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })

      await expect(heading).toHaveText('Arrival')
      await window.getByLabel('AI key').fill('sk-e2e-brief')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(heading).toHaveText('Desk')

      dataSourcePath = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) {
          throw new Error('window.desk is not exposed by the preload script')
        }
        const envelope = await desk.getDataSource()
        if (!envelope.ok) {
          throw new Error(`data-source:get failed: ${envelope.error.code}`)
        }
        return envelope.data.path
      })

      const root = briefRoot(window)
      await expect(root).toHaveAttribute('data-brief-state', 'first-look-missing')
      await expect(root).toContainText(join(dataSourcePath, 'workbook.csv'))
      await expect(root).toContainText(CSV_HEADER)
      // The seeded inbox still renders next to the first-look card.
      await expect(root).toContainText('2 unread')
      await expect(root).toContainText('Welcome to Nexuus')
      // The first look offers no way to change the data source.
      await expect(
        root.getByRole('button', { name: /folder|choose|pick|change|source/i }),
      ).toHaveCount(0)
      await expect(window.getByRole('alert')).toHaveCount(0)
    } finally {
      await first.close()
    }

    // Launch 2: v1 is on disk. The desk is reached with no input and records the first snapshot.
    writeFileSync(join(dataSourcePath, 'workbook.csv'), WORKBOOK_V1)
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()

      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(window.getByRole('heading', { level: 1, name: 'Arrival' })).toHaveCount(0)
      const root = briefRoot(window)
      await expect(root).toHaveAttribute('data-brief-state', 'no-baseline')
      await expect(root).toContainText('First look')
      await expect(root).toContainText('2 unread')
    } finally {
      await second.close()
    }

    // Launch 3: v2 is on disk (one added, one changed, one removed), well inside 24 hours.
    writeFileSync(join(dataSourcePath, 'workbook.csv'), WORKBOOK_V2)
    const third = await launch(userDataDir)
    try {
      const window = await third.firstWindow()

      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      const root = briefRoot(window)
      await expect(root).toHaveAttribute('data-brief-state', 'ok-changes-uncovered')
      await expect(root).toContainText('Since ')
      await expect(root).toContainText('less than 24 hours')
      await expect(root).toContainText('1 added')
      await expect(root).toContainText('1 changed')
      await expect(root).toContainText('1 removed')
      await expect(root).toContainText('2 unread')

      // Highlights keep the composer's order: changed, then added, then removed.
      const text = collapse((await root.textContent()) ?? '')
      const order = ['Edit row', 'New row', 'Gone row'].map((label) => text.lastIndexOf(label))
      expect(order.every((index) => index >= 0)).toBe(true)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(text).toContain('+1.50')
      expect(text).toContain('12.50')
      expect(text).toContain('-45.50')
      await expect(window.getByRole('alert')).toHaveCount(0)

      const screenshotPath = testInfo.outputPath('brief.png')
      await window.screenshot({ path: screenshotPath })
      await testInfo.attach('brief.png', { path: screenshotPath, contentType: 'image/png' })
    } finally {
      await third.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
