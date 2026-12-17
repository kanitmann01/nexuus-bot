import { expect, test } from '@playwright/test'
import { launch } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const isolated = { NEXUUS_MAIL_FOLDER: '', OneDrive: '', OneDriveCommercial: '' }

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('the Desk tour opens once after unlocked arrival and can be replayed', async ({}, info) => {
  const folder = makeUserDataDir()
  try {
    const first = await launch(folder, isolated)
    try {
      await first.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setSize(900, 600),
      )
      const window = await first.firstWindow()
      const tour = window.getByRole('dialog', { name: 'Desk tour' })
      await expect(window.getByRole('heading', { name: 'Create your local profile' })).toBeVisible()
      await expect(tour).toHaveCount(0)
      await enterDesk(window, undefined, { keepTour: true })
      await expect(tour.getByRole('heading', { name: 'See what changed on Desk' })).toBeFocused()
      await expect(window.locator('dialog:modal')).toHaveCount(1)
      await window
        .locator('nav[aria-label="Desk navigation"] button')
        .first()
        .evaluate((button) => {
          button.focus()
        })
      await expect(tour.getByRole('heading', { name: 'See what changed on Desk' })).toBeFocused()
      await window.keyboard.press('Shift+Tab')
      await expect(tour.getByRole('button', { name: 'Next' })).toBeFocused()
      await window.keyboard.press('Tab')
      await expect(tour.getByRole('button', { name: 'Skip tour' })).toBeFocused()
      await window.screenshot({ path: info.outputPath('desk-tour-900.png') })
      await window.keyboard.press('Escape')
      await expect(tour).toHaveCount(0)
      await expect(window.getByRole('button', { name: 'Take the tour' })).toBeFocused()
      await expect(
        window.getByText('You are looking at sample data.', { exact: true }),
      ).toHaveCount(0)
    } finally {
      await first.close()
    }
    const again = await launch(folder, isolated)
    try {
      await again.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setSize(1280, 800),
      )
      const window = await again.firstWindow()
      const tour = window.getByRole('dialog', { name: 'Desk tour' })
      await expect(window.getByRole('heading', { name: 'Unlock your desk' })).toBeVisible()
      await expect(tour).toHaveCount(0)
      await enterDesk(window)
      await expect(tour).toHaveCount(0)
      const reopen = window.getByRole('button', { name: 'Take the tour' })
      await reopen.click()
      await tour.getByRole('button', { name: 'Next' }).click()
      await expect(tour.getByRole('heading', { name: 'Open the source' })).toBeFocused()
      await tour.getByRole('button', { name: 'Next' }).click()
      await expect(
        tour.getByRole('heading', { name: 'Build a briefing you can review' }),
      ).toBeFocused()
      await window.screenshot({ path: info.outputPath('desk-tour-1280.png') })
      await tour.getByRole('button', { name: 'Done' }).click()
      await expect(reopen).toBeFocused()
      await expect(tour).toHaveCount(0)
    } finally {
      await again.close()
    }
  } finally {
    removeUserDataDir(folder)
  }
})
