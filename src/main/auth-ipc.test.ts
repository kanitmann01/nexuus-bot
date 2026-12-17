// @vitest-environment node
import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import { handleAuthRequest, registerIpcHandlers } from './ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: 'http://localhost:5173' }
type Listener = (event: unknown, payload?: unknown) => unknown

const event = (url = appFileUrl) => {
  const frame = { url }
  return { sender: { mainFrame: frame }, senderFrame: frame }
}

const register = (
  unlocked: () => boolean,
  hooks: { onUnlocked?: () => void; onLocked?: () => void } = {},
) => {
  const listeners = new Map<string, Listener>()
  const prepare = vi.fn(() => ({ all: () => [] }))
  const ipcMain = {
    handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
  } as unknown as IpcMain
  const session = Symbol('fixture-session')
  const auth = {
    isUnlocked: unlocked,
    unlockedSession: () => (unlocked() ? session : null),
    getState: vi.fn(() => ({
      state: (unlocked() ? 'unlocked' : 'locked') as 'unlocked' | 'locked',
    })),
    setup: vi.fn(async () => ({ state: 'unlocked' as const })),
    login: vi.fn(async () => ({ state: 'unlocked' as const })),
    logout: vi.fn(() => ({ state: 'locked' as const })),
  }
  registerIpcHandlers(ipcMain, {
    navigationTargets,
    database: { sqlite: { prepare } },
    auth,
    onAuthUnlocked: hooks.onUnlocked,
    onAuthLocked: hooks.onLocked,
    model: {},
  } as never)
  const listener = (channel: string): Listener => {
    const found = listeners.get(channel)
    if (!found) throw new Error(`missing handler ${channel}`)
    return found
  }
  return { listener, auth, prepare }
}

describe('auth IPC', () => {
  it('allows auth status while locked and rejects every other channel', async () => {
    const { listener, prepare } = register(() => false)
    await expect(listener(IPC_CHANNELS.authStatus)(event(), undefined)).resolves.toEqual({
      ok: true,
      data: { state: 'locked' },
    })
    expect(listener(IPC_CHANNELS.ledgerList)(event(), undefined)).toMatchObject({
      ok: false,
      error: { code: 'LOCKED' },
    })
    expect(prepare).not.toHaveBeenCalled()
  })

  it('releases the other channels once auth reports unlocked', async () => {
    let unlocked = false
    const { listener, prepare } = register(() => unlocked)
    expect(listener(IPC_CHANNELS.ledgerList)(event(), undefined)).toMatchObject({
      ok: false,
      error: { code: 'LOCKED' },
    })
    unlocked = true
    expect(listener(IPC_CHANNELS.ledgerList)(event(), undefined)).toEqual({
      ok: true,
      data: [],
    })
    expect(prepare).toHaveBeenCalledTimes(1)
  })

  it('unlocks through setup and announces the lock transition on logout', async () => {
    const onUnlocked = vi.fn()
    const onLocked = vi.fn()
    const { listener, auth } = register(() => false, { onUnlocked, onLocked })
    const setupResult = await listener(IPC_CHANNELS.authSetup)(event(), {
      passphrase: 'correct horse battery',
    })
    expect(setupResult).toEqual({ ok: true, data: { state: 'unlocked' } })
    expect(auth.setup).toHaveBeenCalledWith('correct horse battery')
    expect(onUnlocked).toHaveBeenCalledOnce()
    expect(onLocked).not.toHaveBeenCalled()

    await expect(listener(IPC_CHANNELS.authLogout)(event(), undefined)).resolves.toEqual({
      ok: true,
      data: { state: 'locked' },
    })
    expect(auth.logout).toHaveBeenCalledOnce()
    expect(onLocked).toHaveBeenCalledOnce()
  })

  it('rejects short setup passphrases and untrusted callers before touching auth', async () => {
    const { auth } = register(() => false)
    const short = await handleAuthRequest({
      senderUrl: appFileUrl,
      payload: { passphrase: 'short' },
      navigationTargets,
      auth,
      action: 'setup',
    })
    expect(short).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    const untrusted = await handleAuthRequest({
      senderUrl: 'https://evil.example/',
      payload: undefined,
      navigationTargets,
      auth,
      action: 'status',
    })
    expect(untrusted).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    expect(auth.getState).not.toHaveBeenCalled()
  })
})
