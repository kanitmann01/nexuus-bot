import { expect, type Page } from '@playwright/test'

/**
 * Takes a fresh packaged profile through the setup modal: keep the current data
 * source, enter an optional AI key, leave mail and calendar for later, and open
 * the desk. A profile that already completed setup is left alone.
 */
export const enterDesk = async (window: Page, key?: string): Promise<void> => {
  const dialog = window.getByRole('dialog')
  // The gate resolves after the first window exists: wait for either the modal
  // or the desk shell before deciding, so a slow arrival is not read as "done".
  await window.locator('[role="dialog"], nav[aria-label="Desk navigation"]').first().waitFor()
  if ((await dialog.count()) === 0) return
  await expect(dialog).toBeVisible()
  const profile = dialog.getByRole('heading', { name: 'Your local desk' })
  if (await profile.isVisible()) {
    await dialog.getByRole('button', { name: 'Continue on this device' }).click()
  }
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await expect(dialog.getByRole('heading', { name: 'Your AI connection' })).toBeVisible()
  if (key !== undefined) await dialog.getByLabel('AI key').fill(key)
  await dialog
    .getByRole('button', { name: key === undefined ? 'Set up later' : 'Continue' })
    .click()
  await dialog.getByRole('button', { name: 'Open my desk' }).click()
  await expect(dialog).toHaveCount(0)
}
