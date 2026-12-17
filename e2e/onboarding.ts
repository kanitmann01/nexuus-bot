import { expect, type Page } from '@playwright/test'

export const E2E_PROFILE_PASSPHRASE = 'e2e-local-profile-passphrase'

/**
 * Passes the local profile gate: creates the profile on a fresh data folder and
 * unlocks it on a relaunch. A profile that is already unlocked is left alone.
 */
export const passLocalProfileGate = async (window: Page): Promise<void> => {
  const setup = window.getByRole('heading', { name: 'Create your local profile' })
  const unlock = window.getByRole('heading', { name: 'Unlock your desk' })
  await window.locator('h1, [role="dialog"], nav[aria-label="Desk navigation"]').first().waitFor()
  if (await setup.count()) {
    await window.getByLabel('Passphrase', { exact: true }).fill(E2E_PROFILE_PASSPHRASE)
    await window.getByLabel('Confirm passphrase').fill(E2E_PROFILE_PASSPHRASE)
    await window.getByRole('button', { name: 'Create profile and open desk' }).click()
  } else if (await unlock.count()) {
    await window.getByLabel('Passphrase', { exact: true }).fill(E2E_PROFILE_PASSPHRASE)
    await window.getByRole('button', { name: 'Unlock desk' }).click()
  }
  await expect(
    window.getByRole('heading', { name: /^(Create your local profile|Unlock your desk)$/ }),
  ).toHaveCount(0)
}

/**
 * Takes a fresh packaged profile through the local profile gate and setup modal:
 * keep the current data source, enter an optional AI key, leave mail and
 * calendar for later, and open the desk. A profile that already completed setup
 * is unlocked and left alone.
 */
export const dismissDeskTour = async (window: Page): Promise<void> => {
  const tour = window.getByRole('dialog', { name: 'Desk tour' })
  await tour.getByRole('button', { name: 'Skip tour' }).click()
  await expect(tour).toHaveCount(0)
}

export const enterDesk = async (
  window: Page,
  key?: string,
  options?: { keepTour?: boolean },
): Promise<void> => {
  await passLocalProfileGate(window)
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
  if (!options?.keepTour) await dismissDeskTour(window)
}
