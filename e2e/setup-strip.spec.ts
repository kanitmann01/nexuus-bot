import { _electron as electron, expect, test } from '@playwright/test'
import { dismissDeskTour, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a packaged desk shows the Get started strip after setup, previews the sample, and hides on Not now', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const app = await electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
    // A fresh profile must not inherit a developer data, mail or OneDrive override.
    env: {
      ...(process.env as Record<string, string>),
      NEXUUS_DATA_DIR: '',
      NEXUUS_MAIL_FOLDER: '',
      OneDrive: '',
      OneDriveCommercial: '',
    },
  })

  try {
    const window = await app.firstWindow()
    await passLocalProfileGate(window)
    const dialog = window.getByRole('dialog')
    await expect(dialog).toBeVisible()

    // Finish setup without choosing the sample or an AI key.
    await dialog.getByRole('button', { name: 'Continue on this device' }).click()
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog.getByRole('heading', { name: 'Your AI connection' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Set up later' }).click()
    await expect(dialog.getByRole('heading', { name: 'Mail and calendar' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Open my desk' }).click()
    await dismissDeskTour(window)

    // After the modal, the strip offers the three steps and the labelled sample.
    const strip = window.getByRole('region', { name: 'Get started' })
    await expect(strip).toBeVisible()
    await expect(strip.getByRole('button', { name: 'Add AI key' })).toBeVisible()
    await expect(strip.getByRole('button', { name: 'Choose folder' })).toBeVisible()
    await expect(strip.getByRole('button', { name: 'Connect Outlook' })).toBeVisible()
    await expect(strip.getByText(/sample sources do not count/i)).toHaveCount(0)

    // One press seeds the sample; the strip keeps every step not-done and says so.
    await strip.getByRole('button', { name: 'Try sample data' }).click()
    await expect(strip.getByText(/You are looking at sample data/)).toBeVisible()
    await expect(window.getByText('You are looking at sample data.').first()).toBeVisible()
    await expect(strip.getByRole('button', { name: 'Choose folder' })).toBeVisible()
    await expect(strip.getByRole('button', { name: 'Try sample data' })).toHaveCount(0)

    const screenshotPath = testInfo.outputPath('setup-strip-sample.png')
    await window.screenshot({ path: screenshotPath })
    await testInfo.attach('setup-strip-sample.png', {
      path: screenshotPath,
      contentType: 'image/png',
    })

    // Hiding the sample clears it; the steps are offered again with the sample offer.
    await strip.getByRole('button', { name: 'Hide sample data' }).click()
    await expect(strip.getByText(/You are looking at sample data/)).toHaveCount(0)
    await expect(strip.getByRole('button', { name: 'Try sample data' })).toBeVisible()

    // Not now hides the strip for this session.
    await strip.getByRole('button', { name: 'Not now' }).click()
    await expect(window.getByRole('region', { name: 'Get started' })).toHaveCount(0)
  } finally {
    await app.close()
    removeUserDataDir(userDataDir)
  }
})
