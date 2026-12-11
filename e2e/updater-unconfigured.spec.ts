// #259: a packaged --dir build has no baked feed URL (build/app-update.yml holds
// only the cache name), so without the environment override the panel must say
// so and the Check button must stay disabled. Regression pinned: showing a
// configured feed (or an enabled Check) for a build that cannot check.
import { _electron as electron, expect, test } from '@playwright/test'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('packaged build without a feed shows not-configured and disables Check', async () => {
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
      await enterDesk(window, 'sk-e2e-unconfigured')
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      const panel = window.getByRole('region', { name: 'Updates' })
      await expect(panel).toHaveAttribute('data-update-state', 'not-configured')
      await expect(panel.getByText('Updates are not configured in this build')).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Check for updates' })).toBeDisabled()
      const feed = await window.evaluate(() =>
        (
          globalThis as unknown as {
            desk: { getUpdateFeed(): Promise<unknown> }
          }
        ).desk.getUpdateFeed(),
      )
      expect(feed).toMatchObject({ ok: true, data: { configured: false, host: null } })
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
