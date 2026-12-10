import { createServer } from 'node:net'
import { _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('packaged app does not contact the update feed until an explicit check', async () => {
  const userDataDir = makeUserDataDir()
  let connections = 0
  const server = createServer((socket) => {
    connections += 1
    socket.destroy()
  })
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
      env: { ...process.env, NEXUUS_UPDATE_FEED_URL: `https://127.0.0.1:${address.port}/` },
    })
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Arrival')
      const initial = await window.evaluate(async () => {
        const desk = (globalThis as typeof globalThis & { desk: DeskApi }).desk
        return [await desk.getUpdateState(), await desk.getUpdateChannel()]
      })
      expect(initial).toEqual([
        { ok: true, data: { status: 'idle', version: null } },
        { ok: true, data: { channel: 'alpha' } },
      ])
      await window.getByLabel('AI key').fill('sk-e2e-update')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      const panel = window.getByRole('region', { name: 'Updates' })
      await expect(panel).toHaveAttribute('data-update-state', 'idle')
      const version = await app.evaluate(({ app }) => app.getVersion())
      await expect(panel.getByText(`Version ${version}`)).toBeVisible()
      await expect(
        panel.getByText(`Checks 127.0.0.1:${address.port} when you press Check`),
      ).toBeVisible()
      await new Promise((resolveWait) => setTimeout(resolveWait, 3000))
      expect(connections).toBe(0)
      await panel.getByRole('button', { name: 'Check for updates' }).click()
      await expect(panel.locator('[data-error-code="UPDATE_CHECK_FAILED"]')).toBeVisible()
      expect(connections).toBeGreaterThan(0)
    } finally {
      await app.close()
    }
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    removeUserDataDir(userDataDir)
  }
})
