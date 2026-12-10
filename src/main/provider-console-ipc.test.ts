// @vitest-environment node
import { pathToFileURL } from 'node:url'
import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import { handleProviderConsoleRequest, type IpcHandlerOptions, registerIpcHandlers } from './ipc'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl, devServerUrl: undefined }

const request = (
  overrides: {
    senderUrl?: string | null
    payload?: unknown
    openExternal?: (url: string) => Promise<void>
  } = {},
) =>
  handleProviderConsoleRequest({
    senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
    payload: 'payload' in overrides ? overrides.payload : { providerId: 'openai' },
    navigationTargets,
    openExternal: overrides.openExternal ?? (async () => {}),
  })

describe('provider:open-console IPC', () => {
  it('refuses an untrusted sender before resolving anything', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(request({ senderUrl: 'https://evil.example', openExternal })).resolves.toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it.each([
    undefined,
    {},
    { providerId: '' },
    { providerId: 3 },
    { providerId: 'openai', extra: true },
  ])('refuses malformed payload %j', async (payload) => {
    const openExternal = vi.fn(async () => {})
    await expect(request({ payload, openExternal })).resolves.toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens the allow-listed page for a known provider id', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(request({ openExternal })).resolves.toEqual({ ok: true, data: { opened: true } })
    expect(openExternal).toHaveBeenCalledWith('https://platform.openai.com/api-keys')
  })

  it('refuses an unknown provider id and opens nothing', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(
      request({ payload: { providerId: 'not-a-provider' }, openExternal }),
    ).resolves.toEqual({ ok: true, data: { opened: false } })
    expect(openExternal).not.toHaveBeenCalled()
  })
})

describe('provider:open-console through the registered IPC handler', () => {
  it('runs the registered listener for a trusted sender', async () => {
    type Listener = (
      event: { senderFrame: { url: string } | null },
      payload?: unknown,
    ) => Promise<unknown>
    const listeners = new Map<string, Listener>()
    const ipcMain = {
      handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
    } as unknown as IpcMain
    const openExternal = vi.fn(async () => {})
    registerIpcHandlers(ipcMain, {
      navigationTargets,
      openExternal,
      model: { chat: async () => ({ ok: true, data: { text: '', model: '' } }) },
    } as unknown as IpcHandlerOptions)

    const listener = listeners.get(IPC_CHANNELS.providerOpenConsole)
    if (!listener) throw new Error('no handler registered for provider:open-console')
    await expect(
      listener({ senderFrame: { url: appFileUrl } }, { providerId: 'openai' }),
    ).resolves.toEqual({ ok: true, data: { opened: true } })
    expect(openExternal).toHaveBeenCalledWith('https://platform.openai.com/api-keys')
  })
})
