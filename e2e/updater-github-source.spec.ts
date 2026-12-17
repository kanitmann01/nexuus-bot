// A packaged --dir build with no NEXUUS_UPDATE_FEED_URL override resolves the
// public GitHub Releases by default (D114), so the panel shows github.com and
// Check stays enabled. Check is never pressed here, so no network is contacted.
import { _electron as electron, expect, test } from '@playwright/test'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('packaged build without an override resolves the GitHub update source', async () => {
  const userDataDir = makeUserDataDir()
  // An override in the developer's own environment would configure this build.
  const env = { ...process.env } as Record<string, string>
  delete env.NEXUUS_UPDATE_FEED_URL
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
      env,
    })
    try {
      const window = await app.firstWindow()
      await enterDesk(window)
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      const panel = window.getByRole('region', { name: 'Updates' })
      await expect(panel).toHaveAttribute('data-update-state', 'idle')
      await expect(panel.getByText('Checks github.com when you press Check')).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Check for updates' })).toBeEnabled()
      await expect(
        panel.getByText('This build cannot install or roll back updates from Settings.'),
      ).toBeVisible()
      await expect(
        panel.getByRole('button', { name: /Install and restart|Roll back to/ }),
      ).toHaveCount(0)
      const feed = await window.evaluate(() =>
        (
          globalThis as unknown as {
            desk: { getUpdateFeed(): Promise<unknown> }
          }
        ).desk.getUpdateFeed(),
      )
      expect(feed).toMatchObject({
        ok: true,
        data: { configured: true, host: 'github.com', installSupported: false },
      })
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
