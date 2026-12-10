import { expect, type Page, test } from '@playwright/test'
import { launch, startModelStub } from './ask-helpers'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

// The settings surface must survive a relaunch, and a saved endpoint must apply
// to the next ask in the same run. A stub endpoint proves the second half: the
// answer can only arrive if the newly saved base URL was read without a restart.
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('settings persist across a relaunch and apply to the next ask', async ({}) => {
  const userDataDir = makeUserDataDir()
  const stub = await startModelStub({ reply: () => 'The saved endpoint answered.' })
  const openSettings = async (window: Page): Promise<void> => {
    await window
      .getByRole('navigation', { name: 'Desk navigation' })
      .getByRole('button', { name: 'Settings' })
      .click()
  }
  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-settings')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      await openSettings(window)
      await window.locator('[data-setting-parity] summary').click()
      const workbook = window.getByRole('checkbox', { name: 'Sales workbook watching' })
      await expect(workbook).toBeChecked()
      await expect(window.getByRole('combobox', { name: 'Notifications per day' })).toHaveValue('3')

      // A saved change takes effect on the next ask without a restart.
      await workbook.uncheck()
      await window.getByRole('combobox', { name: 'Notifications per day' }).selectOption('1')
      const endpoint = window.getByLabel('AI endpoint')
      await endpoint.fill(stub.url)
      await window
        .locator('[data-setting-key="llm_base"]')
        .getByRole('button', { name: 'Save' })
        .click()
      await expect(window.getByText('AI endpoint saved.')).toBeVisible()

      const key = window.getByLabel(/^AI key/)
      await key.fill('sk-e2e-settings')
      await window
        .locator('[data-setting-key="llm_key"]')
        .getByRole('button', { name: 'Save' })
        .click()
      await expect(
        window.locator('[data-setting-key="llm_key"]').getByText('Saved', { exact: true }),
      ).toBeVisible()

      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Desk' })
        .click()
      await window.getByLabel('Ask a question').fill('E2E-SETTINGS next action')
      await window.getByRole('button', { name: 'Ask' }).click()
      await expect(window.getByText('The saved endpoint answered.')).toBeVisible()
      expect(stub.requestCount).toBeGreaterThan(0)
    } finally {
      await first.close()
    }

    // Relaunch on the same profile: every value is read back from the database.
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await openSettings(window)
      await window.locator('[data-setting-parity] summary').click()
      await expect(
        window.getByRole('checkbox', { name: 'Sales workbook watching' }),
      ).not.toBeChecked()
      await expect(window.getByRole('combobox', { name: 'Notifications per day' })).toHaveValue('1')
      await expect(window.getByLabel('AI endpoint')).toHaveValue(stub.url)
      await expect(
        window.locator('[data-setting-key="llm_key"]').getByText('Saved', { exact: true }),
      ).toBeVisible()
    } finally {
      await second.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
