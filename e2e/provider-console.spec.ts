import { expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { launch } from './ask-helpers'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }
type MainGlobal = typeof globalThis & { __openedConsole?: string[] }

// The provider page is opened by main from its own allow-listed map: the
// renderer only names a provider id, and the window-open handler is not a path
// to the shell. A throwaway profile keeps this away from real app data.
test('a provider console request goes through main and an unknown id is refused', async () => {
  const userDataDir = makeUserDataDir()
  try {
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await window.getByLabel('AI key').fill('sk-e2e-provider-console')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      // Record what main hands the OS instead of letting the test open a browser.
      await app.evaluate(({ shell }) => {
        const record: string[] = []
        ;(globalThis as MainGlobal).__openedConsole = record
        shell.openExternal = async (url: string) => {
          record.push(url)
        }
      })

      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings' })
        .click()
      await window.getByRole('combobox', { name: 'Provider' }).selectOption('openai')
      await window.getByRole('button', { name: 'Open OpenAI API keys' }).click()

      await expect
        .poll(() => app.evaluate(() => (globalThis as MainGlobal).__openedConsole))
        .toEqual(['https://platform.openai.com/api-keys'])

      const refused = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        return desk.openProviderConsole({ providerId: 'not-a-provider' })
      })
      expect(refused).toEqual({ ok: true, data: { opened: false } })
      expect(await app.evaluate(() => (globalThis as MainGlobal).__openedConsole)).toEqual([
        'https://platform.openai.com/api-keys',
      ])
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
