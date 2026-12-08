import { _electron as electron, expect, test } from '@playwright/test'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('the packaged desk shell opens and switches views', async () => {
  const userDataDir = makeUserDataDir()

  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })

    try {
      const window = await app.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      const rail = window.getByRole('navigation', { name: 'Desk navigation' })

      await expect(heading).toHaveText('Desk')
      await expect(rail.getByRole('button')).toHaveCount(5)
      // The footer version only appears after the preload -> main IPC round trip succeeds.
      await expect(window.getByText(/^Version /)).toBeVisible()

      await rail.getByRole('button', { name: 'Memory' }).click()

      await expect(heading).toHaveText('Memory')
      await expect(rail.getByRole('button', { name: 'Memory' })).toHaveAttribute(
        'aria-current',
        'page',
      )
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
