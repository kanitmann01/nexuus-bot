import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

/** Launches the packaged app against one profile, so a relaunch reuses its data. */
const launch = (userDataDir: string): Promise<ElectronApplication> =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
    // Blank any developer override so the run can only touch the disposable profile.
    env: { ...(process.env as Record<string, string>), NEXUUS_DATA_DIR: '' },
  })

test('entering the desk without a key survives a relaunch', async () => {
  const userDataDir = makeUserDataDir()

  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })

      // A fresh profile starts in the setup modal, over the desk.
      await passLocalProfileGate(window)
      await expect(window.getByRole('dialog')).toBeVisible()
      await enterDesk(window)
      await expect(heading).toHaveText('Desk')
    } finally {
      await first.close()
    }

    // Same profile, fresh process, still no key: the completed Arrival opens the desk.
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })

      await passLocalProfileGate(window)
      await expect(heading).toHaveText('Desk')
      await expect(window.getByRole('dialog')).toHaveCount(0)
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
