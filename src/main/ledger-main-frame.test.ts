// @vitest-environment node
// ledger:list is answered only to the main frame of an app window: a subframe
// with a trusted URL is UNTRUSTED_SENDER and the database is never read.
import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import { registerIpcHandlers } from './ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: 'http://localhost:5173' }

type Listener = (event: unknown, payload?: unknown) => unknown

const register = () => {
  const prepare = vi.fn(() => ({ all: () => [] }))
  const listeners = new Map<string, Listener>()
  const ipcMain = {
    handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
  } as unknown as IpcMain
  registerIpcHandlers(ipcMain, {
    navigationTargets,
    database: { sqlite: { prepare } },
    model: {},
  } as never)
  const listener = listeners.get(IPC_CHANNELS.ledgerList)
  if (!listener) throw new Error('no ledger:list handler')
  return { listener, prepare }
}

describe('ledger:list main-frame guard', () => {
  it.each([appFileUrl, 'http://localhost:5173/index.html'])(
    'rejects a subframe at the trusted URL %s without reading the database',
    async (url) => {
      const { listener, prepare } = register()
      const mainFrame = { url }
      const subframe = { url }
      const result = await listener({ sender: { mainFrame }, senderFrame: subframe }, undefined)
      expect(result).toEqual({
        ok: false,
        error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
      })
      expect(prepare).not.toHaveBeenCalled()
    },
  )

  it('answers the main frame and does read the database', async () => {
    const { listener, prepare } = register()
    const mainFrame = { url: appFileUrl }
    const result = await listener({ sender: { mainFrame }, senderFrame: mainFrame }, undefined)
    expect(result).toEqual({ ok: true, data: [] })
    expect(prepare).toHaveBeenCalledTimes(1)
  })
})
