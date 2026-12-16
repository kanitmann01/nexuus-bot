import { expect, type Page, test } from '@playwright/test'
import { launch, startModelStub } from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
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
      await enterDesk(window, 'sk-e2e-settings')
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      await openSettings(window)
      await expect(window.getByLabel('AI key')).toBeVisible()

      // Role-scoped: the "Base URL" hint trigger also carries aria-label="Base URL",
      // so getByLabel('Base URL') matches two elements and fails strict mode.
      const endpoint = window.getByRole('textbox', { name: 'Base URL' })
      await endpoint.fill(stub.url)
      await window.getByRole('button', { name: 'Save endpoint' }).click()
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

      await window.getByRole('button', { name: 'Test connection' }).click()
      await expect(window.getByText(/^Connected, checked \d{2}:\d{2}\.$/)).toBeVisible()

      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Desk' })
        .click()
      await window.getByLabel('Ask a question').fill('E2E-SETTINGS next action')
      await window.getByRole('button', { name: 'Ask' }).click()
      await expect(
        window
          .getByRole('region', { name: 'Conversation' })
          .getByText('The saved endpoint answered.'),
      ).toBeVisible()
      expect(stub.requestCount).toBeGreaterThan(0)
    } finally {
      await first.close()
    }

    // Relaunch on the same profile: every value is read back from the database.
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await openSettings(window)
      await expect(window.getByRole('textbox', { name: 'Base URL' })).toHaveValue(stub.url)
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
