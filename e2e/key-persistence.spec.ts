import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { AI_KEY_SECRET_NAME } from '../src/shared/first-run'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

/** Launches the packaged app against one profile, so a relaunch reuses its data. */
const launch = (userDataDir: string): Promise<ElectronApplication> =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
  })

test('the key entered once survives a restart and is never asked again', async () => {
  const userDataDir = makeUserDataDir()

  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })

      await expect(heading).toHaveText('Arrival')
      await window.getByLabel('AI key').fill('sk-e2e-persisted')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(heading).toHaveText('Desk')
    } finally {
      await first.close()
    }

    // Same profile, fresh process: the stored key must open the desk directly.
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })

      await expect(heading).toHaveText('Desk')
      await expect(window.getByRole('heading', { level: 1, name: 'Arrival' })).toHaveCount(0)

      const exists = await window.evaluate(async (secretName) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) {
          throw new Error('window.desk is not exposed by the preload script')
        }
        const envelope = await desk.hasSecret(secretName)
        if (!envelope.ok) {
          throw new Error(`secret:has failed: ${envelope.error.code}`)
        }
        return envelope.data.exists
      }, AI_KEY_SECRET_NAME)
      expect(exists).toBe(true)

      const stored = await window.evaluate(async (secretName) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) {
          throw new Error('window.desk is not exposed by the preload script')
        }
        const envelope = await desk.getSecret(secretName)
        if (!envelope.ok) {
          throw new Error(`secret:get failed: ${envelope.error.code}`)
        }
        return envelope.data.value
      }, AI_KEY_SECRET_NAME)
      expect(stored).toBe('sk-e2e-persisted')
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
