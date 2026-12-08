// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { handleUpdaterRequest } from '../ipc'
import type { Updater } from './updater'

const createFake = (): Updater => ({
  getState: vi.fn(() => ({ status: 'idle' as const, version: null })),
  check: vi.fn(async () => ({ status: 'available' as const, version: '0.2.0-alpha.2' })),
  download: vi.fn(async () => ({ status: 'downloaded' as const, version: '0.2.0-alpha.2' })),
  install: vi.fn(),
  getChannel: vi.fn(() => 'alpha' as const),
  setChannel: vi.fn((channel) => channel),
})

const request = (
  updater: Updater,
  action: 'state' | 'check' | 'download' | 'install' | 'get-channel' | 'set-channel',
  payload: unknown = undefined,
  senderUrl = 'file:///app/index.html',
) =>
  handleUpdaterRequest({
    updater,
    action,
    payload,
    senderUrl,
    navigationTargets: { appFileUrl: 'file:///app/index.html', devServerUrl: undefined },
  })

describe('updater IPC', () => {
  it('validates sender and input before invoking the service', async () => {
    const updater = createFake()
    expect(await request(updater, 'check', undefined, 'https://evil.example')).toMatchObject({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER' },
    })
    expect(await request(updater, 'set-channel', { channel: 'beta' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(await request(updater, 'install', { injected: true })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(updater.check).not.toHaveBeenCalled()
    expect(updater.setChannel).not.toHaveBeenCalled()
    expect(updater.install).not.toHaveBeenCalled()
  })
  it('exposes state, explicit operations and channels', async () => {
    const updater = createFake()
    expect(await request(updater, 'state')).toEqual({
      ok: true,
      data: { status: 'idle', version: null },
    })
    expect(await request(updater, 'check')).toEqual({
      ok: true,
      data: { status: 'available', version: '0.2.0-alpha.2' },
    })
    expect(await request(updater, 'download')).toEqual({
      ok: true,
      data: { status: 'downloaded', version: '0.2.0-alpha.2' },
    })
    expect(await request(updater, 'install')).toEqual({
      ok: true,
      data: { status: 'idle', version: null },
    })
    expect(await request(updater, 'get-channel')).toEqual({ ok: true, data: { channel: 'alpha' } })
    expect(await request(updater, 'set-channel', { channel: 'stable' })).toEqual({
      ok: true,
      data: { channel: 'stable' },
    })
    expect(updater.install).toHaveBeenCalledOnce()
  })
})
