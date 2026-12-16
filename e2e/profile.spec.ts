import { _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { E2E_PROFILE_PASSPHRASE, enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('a local profile locks IPC, logs out, and requires the passphrase after restart', async () => {
  const userDataDir = makeUserDataDir()
  const launch = () =>
    electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
      env: { ...(process.env as Record<string, string>), NEXUUS_DATA_DIR: '' },
    })

  try {
    const first = await launch()
    try {
      const window = await first.firstWindow()
      await expect(window.getByRole('heading', { name: 'Create your local profile' })).toBeVisible()
      const blocked = await window.evaluate(async () => {
        const desk = (globalThis as typeof globalThis & { desk: DeskApi }).desk
        return desk.listSettings()
      })
      expect(blocked).toMatchObject({ ok: false, error: { code: 'LOCKED' } })

      await enterDesk(window)
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings' })
        .click()
      await window.getByRole('button', { name: 'Log out' }).click()
      await expect(window.getByRole('heading', { name: 'Unlock your desk' })).toBeVisible()
      const blockedAfterLogout = await window.evaluate(async () => {
        const desk = (globalThis as typeof globalThis & { desk: DeskApi }).desk
        return desk.listSettings()
      })
      expect(blockedAfterLogout).toMatchObject({ ok: false, error: { code: 'LOCKED' } })

      await window.getByLabel('Passphrase', { exact: true }).fill('wrong passphrase')
      await window.getByRole('button', { name: 'Unlock desk' }).click()
      await expect(window.getByRole('alert')).toHaveText('That passphrase is not correct.')
      await window.getByLabel('Passphrase', { exact: true }).fill(E2E_PROFILE_PASSPHRASE)
      await window.getByRole('button', { name: 'Unlock desk' }).click()
      await expect(window.getByRole('heading', { level: 1, name: 'Desk' })).toBeVisible()
    } finally {
      await first.close()
    }

    const second = await launch()
    try {
      const window = await second.firstWindow()
      await expect(window.getByRole('heading', { name: 'Unlock your desk' })).toBeVisible()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1, name: 'Desk' })).toBeVisible()
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
