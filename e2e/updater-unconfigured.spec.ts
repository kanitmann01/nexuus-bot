// #259: what a packaged build shows in the Updates panel when no
// NEXUUS_UPDATE_FEED_URL override is set. app-builder-lib@26.18.0 only skips
// writing the generated app-update.yml for darwin without dmg/zip targets and
// for Windows without a suitable installer target (PublishManager.js
// onAfterPack); Linux has no such condition, so a Linux --dir build carries the
// feed while a Windows or macOS --dir build stays unconfigured. Regression
// pinned: showing a configured feed (or an enabled Check) on a build that
// cannot check, and the reverse on Linux. Check is never pressed here.
import { _electron as electron, expect, test } from '@playwright/test'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

const linux = process.platform === 'linux'

test('packaged build without an override: not-configured on Windows and macOS, baked feed on Linux', async () => {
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
      if (linux) {
        await expect(panel).not.toHaveAttribute('data-update-state', 'not-configured')
        await expect(
          panel.getByText('Checks kanitmann01.github.io when you press Check'),
        ).toBeVisible()
        await expect(panel.getByRole('button', { name: 'Check for updates' })).toBeEnabled()
      } else {
        await expect(panel).toHaveAttribute('data-update-state', 'not-configured')
        await expect(panel.getByText('Updates are not configured in this build')).toBeVisible()
        await expect(panel.getByRole('button', { name: 'Check for updates' })).toBeDisabled()
      }
      const feed = await window.evaluate(() =>
        (
          globalThis as unknown as {
            desk: { getUpdateFeed(): Promise<unknown> }
          }
        ).desk.getUpdateFeed(),
      )
      expect(feed).toMatchObject({
        ok: true,
        data: linux
          ? { configured: true, host: 'kanitmann01.github.io' }
          : { configured: false, host: null },
      })
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
