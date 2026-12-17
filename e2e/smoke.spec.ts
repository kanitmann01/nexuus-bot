import { _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

test('the packaged desk shell opens and switches views', async () => {
  const userDataDir = makeUserDataDir()

  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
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
      const heading = window.getByRole('heading', { level: 1 })
      const rail = window.getByRole('navigation', { name: 'Desk navigation' })

      // A fresh profile has no AI key yet, so the first run is Arrival. The key
      // is optional there; entering it still proves the secret path before the
      // desk appears.
      await enterDesk(window, 'sk-e2e-smoke')

      await expect(heading).toHaveText('Desk')
      // The rail's full set in order: a new destination fails here by name,
      // not only as a count mismatch.
      await expect(rail.getByRole('button')).toHaveText([
        'Desk',
        'Inbox',
        'Calendar',
        'Agents',
        'Memory',
        'Activity',
        'Studio',
        'Settings',
      ])

      // Drive the same preload API from the renderer page context: the envelope
      // must come back from main, and the UI must render that exact response.
      const envelope = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) {
          throw new Error('window.desk is not exposed by the preload script')
        }
        return desk.getVersion()
      })

      expect(envelope.ok).toBe(true)
      if (!envelope.ok) {
        throw new Error(`app:get-version failed: ${envelope.error.code}`)
      }
      expect(envelope.data.platform).toBe(process.platform)

      // The footer version only appears after the preload -> main IPC round trip succeeds.
      await expect(
        window.getByText(`Version ${envelope.data.version}`, { exact: true }),
      ).toBeVisible()
      // A new desk doesn't try its provider until the owner requests a
      // summary. #217 still requires a calm error for a missing connection.
      const brief = window.getByRole('region', { name: 'Opening brief' })
      await expect(brief).not.toContainText('without a connection')
      await brief.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(brief).toContainText('without a connection')
      await expect(window.getByRole('alert')).toHaveCount(0)

      await rail.getByRole('button', { name: 'Memory' }).click()

      await expect(heading).toHaveText('Memory')
      await expect(rail.getByRole('button', { name: 'Memory' })).toHaveAttribute(
        'aria-current',
        'page',
      )
      await expect(window.getByText('Memory is not available yet')).toBeVisible()

      // #204: the global shortcut opens the one Ask conversation from any view, focuses
      // and selects its input (typing replaces the whole draft), and Escape closes it.
      const shortcut = process.platform === 'darwin' ? 'Meta+K' : 'Control+K'
      await window.keyboard.press(shortcut)
      const askDialog = window.getByRole('dialog', { name: 'Ask conversation' })
      await expect(askDialog).toBeVisible()
      const askInput = askDialog.getByLabel('Ask a question')
      await expect(askInput).toBeFocused()
      await askInput.fill('draft question')
      await window.keyboard.press(shortcut)
      await window.keyboard.type('X')
      await expect(askInput).toHaveValue('X')
      await window.keyboard.press('Escape')
      await expect(askDialog).toBeHidden()
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
