import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import {
  briefRoot,
  CSV_HEADER,
  collapse,
  launch,
  type RendererGlobal,
  unreadLine,
  WORKBOOK_V1,
  WORKBOOK_V2,
} from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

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

      await enterDesk(window, 'sk-e2e-brief')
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
      await expect(root).toContainText('workbook not found yet')
      // Plain words: no file path and no CSV header in the first-look copy.
      await expect(root).not.toContainText(join(dataSourcePath, 'workbook.csv'))
      await expect(root).not.toContainText(CSV_HEADER)
      // The seeded inbox still renders next to the first-look card.
      await expect(unreadLine(root, 2)).toBeVisible()
      await expect(root).toContainText('Welcome to Nexuus')
      // The first look offers a way back to a data source instead of a dead end.
      await expect(root.getByRole('button', { name: 'Choose folder' })).toBeVisible()
      await expect(root.getByRole('button', { name: 'Use the sample desk' })).toBeVisible()
      // #217: an unconfigured connection is calm, not a red narrative alert.
      await root.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(root).toContainText('without a connection')
      await expect(window.getByRole('alert')).toHaveCount(0)
    } finally {
      await first.close()
    }

    // Launch 2: v1 is on disk. The desk is reached with no input and records the first snapshot.
    writeFileSync(join(dataSourcePath, 'workbook.csv'), WORKBOOK_V1)
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)

      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(window.getByRole('dialog')).toHaveCount(0)
      const root = briefRoot(window)
      await expect(root).toHaveAttribute('data-brief-state', 'no-baseline')
      await expect(root).toContainText('First look')
      await expect(unreadLine(root, 2)).toBeVisible()
    } finally {
      await second.close()
    }

    // Launch 3: v2 is on disk (one added, one changed, one removed), well inside 24 hours.
    writeFileSync(join(dataSourcePath, 'workbook.csv'), WORKBOOK_V2)
    const third = await launch(userDataDir)
    try {
      const window = await third.firstWindow()
      await passLocalProfileGate(window)

      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      const root = briefRoot(window)
      await expect(root).toHaveAttribute('data-brief-state', 'ok-changes-uncovered')
      await expect(root).toContainText('Since ')
      await expect(root).toContainText('less than 24 hours')
      await expect(root).toContainText('1 added')
      await expect(root).toContainText('1 changed')
      await expect(root).toContainText('1 removed')
      await expect(unreadLine(root, 2)).toBeVisible()

      // Highlights keep the composer's order: changed, then added, then removed.
      const text = collapse((await root.textContent()) ?? '')
      const order = ['Edit row', 'New row', 'Gone row'].map((label) => text.lastIndexOf(label))
      expect(order.every((index) => index >= 0)).toBe(true)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(text).toContain('+1.50')
      expect(text).toContain('12.50')
      expect(text).toContain('-45.50')
      // #217: no connection still gets a calm line, never an alert.
      await root.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(root).toContainText('without a connection')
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
