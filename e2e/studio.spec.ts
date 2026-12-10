import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import type { StudioPluginDraft } from '../src/shared/studio'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

/** Launches the packaged app against one profile, so a relaunch reuses its data. */
const launch = (userDataDir: string): Promise<ElectronApplication> =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
  })

const draft: StudioPluginDraft = {
  id: 'studio-e2e',
  name: 'Studio e2e',
  version: '0.1.0',
  summary: 'Created by the packaged e2e.',
  category: 'reference',
  tags: ['e2e'],
  icon: 'plugin',
  license: 'MIT',
  manifest: { schemaVersion: 2, id: 'studio-e2e' },
  widgetUi: { type: 'card', elements: [] },
  sample: { bindings: { value: 0 }, state: 'ok' },
}

test('a Studio plugin written through IPC survives a relaunch', async () => {
  const userDataDir = makeUserDataDir()

  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      await expect(heading).toHaveText('Arrival')
      await window.getByLabel('AI key').fill('sk-e2e-studio')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(heading).toHaveText('Desk')

      const created = await window.evaluate(async (plugin) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const envelope = await desk.createStudioPlugin({ draft: plugin })
        if (!envelope.ok) throw new Error(`studio:create failed: ${envelope.error.code}`)
        return envelope.data.plugin
      }, draft)
      expect(created).toMatchObject({ id: 'studio-e2e', revision: 1 })

      const duplicate = await window.evaluate(async (plugin) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const envelope = await desk.createStudioPlugin({ draft: plugin })
        return envelope.ok ? 'created' : envelope.error.code
      }, draft)
      expect(duplicate).toBe('STUDIO_DUPLICATE_ID')

      const updated = await window.evaluate(async (plugin) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const envelope = await desk.updateStudioPlugin({
          draft: { ...plugin, name: 'Studio e2e edited' },
          revision: 1,
        })
        if (!envelope.ok) throw new Error(`studio:update failed: ${envelope.error.code}`)
        return envelope.data.plugin
      }, draft)
      expect(updated).toMatchObject({ name: 'Studio e2e edited', revision: 2 })

      const stale = await window.evaluate(async (plugin) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const envelope = await desk.updateStudioPlugin({ draft: plugin, revision: 1 })
        return envelope.ok ? 'updated' : envelope.error.code
      }, draft)
      expect(stale).toBe('STUDIO_REVISION_CONFLICT')
    } finally {
      await first.close()
    }

    // Same profile, fresh process: the store must have been written to disk.
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      const listed = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const envelope = await desk.listStudioPlugins()
        if (!envelope.ok) throw new Error(`studio:list failed: ${envelope.error.code}`)
        return envelope.data.plugins
      })
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({ id: 'studio-e2e', name: 'Studio e2e edited', revision: 2 })
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
