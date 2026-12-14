import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { CSV_HEADER, launch, type RendererGlobal } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const SENTINEL = 'FRESHNESS-CELL-SENTINEL-7731'

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('source freshness panel: startup states, then Read now picks up a new workbook', async ({}) => {
  const userDataDir = makeUserDataDir()
  try {
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await enterDesk(window, 'sk-e2e-freshness')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      const panel = window.locator('[data-source-freshness]')
      await expect(panel).toBeVisible()
      const workbookRow = panel.locator('[data-source-row="workbook"]')
      const calendarRow = panel.locator('[data-source-row="calendar"]')
      const mailRow = panel.locator('[data-source-row="mail"]')
      await expect(calendarRow).toContainText('Not set up')
      await expect(mailRow).toContainText('Not set up')
      await expect(workbookRow).toContainText('Missing')
      expect(await panel.textContent()).not.toContain(SENTINEL)

      const dataSourcePath = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const envelope = await desk.getDataSource()
        if (!envelope.ok) throw new Error(`data-source:get failed: ${envelope.error.code}`)
        return envelope.data.path
      })
      writeFileSync(
        join(dataSourcePath, 'workbook.csv'),
        [CSV_HEADER, `inv-1,${SENTINEL},100,2026-03-01T00:00:00Z`, ''].join('\n'),
      )

      // Read now is the seam: no hourly wait, the panel re-reads at once.
      await workbookRow.getByRole('button', { name: 'Read now' }).click()
      await expect(workbookRow).toHaveAttribute('data-source-state', 'fresh')
      await expect(workbookRow).toContainText('Fresh')
      await expect(workbookRow).toContainText('workbook.csv')
      await expect(workbookRow).toContainText('Last read')

      // Negative control: no cell content and no full path in the payload.
      const payload = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const result = await desk.getSourceFreshness()
        if (!result.ok) throw new Error(`sources:freshness failed: ${result.error.code}`)
        return JSON.stringify(result.data)
      })
      expect(payload).not.toContain(SENTINEL)
      expect(payload).not.toContain(dataSourcePath)
      // The calendar row was never touched by the workbook poll.
      await expect(calendarRow).toHaveAttribute('data-source-state', 'not-configured')

      // Missing after a success in the same folder is stale/waiting with the
      // last good file name kept, never a first-look missing claim (#277 fix).
      rmSync(join(dataSourcePath, 'workbook.csv'))
      await workbookRow.getByRole('button', { name: 'Read now' }).click()
      await expect(workbookRow).toHaveAttribute('data-source-state', 'stale')
      await expect(workbookRow).toContainText('Stale')
      await expect(workbookRow).toContainText('Waiting for the workbook file to return')
      await expect(workbookRow).toContainText('workbook.csv')
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
