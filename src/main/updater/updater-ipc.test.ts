// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { guardIpcHandlerAsync, handleUpdaterRequest } from '../ipc'
import { type UpdateErrorCode, type Updater, UpdaterError } from './updater'

const createFake = (): Updater => ({
  getState: vi.fn(() => ({ status: 'idle' as const, version: null })),
  getFeed: vi.fn(() => ({ configured: true, host: 'updates.example.com' })),
  check: vi.fn(async () => ({ status: 'available' as const, version: '0.2.0-alpha.2' })),
  download: vi.fn(async () => ({ status: 'downloaded' as const, version: '0.2.0-alpha.2' })),
  install: vi.fn(),
  rollback: vi.fn(async () => ({ status: 'idle' as const, version: null })),
  getChannel: vi.fn(() => 'alpha' as const),
  setChannel: vi.fn((channel) => channel),
})

const request = (
  updater: Updater,
  action:
    | 'state'
    | 'check'
    | 'download'
    | 'install'
    | 'get-channel'
    | 'set-channel'
    | 'get-feed'
    | 'rollback',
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
  it.each([
    ['UPDATE_NOT_CONFIGURED', 'Updates are not configured in this build.'],
    ['UPDATE_FEED_INSECURE', 'The update feed must use HTTPS.'],
    ['UPDATE_IN_PROGRESS', 'An update operation is already in progress.'],
    ['NO_UPDATE_AVAILABLE', 'There is no update to download.'],
    ['NO_UPDATE_DOWNLOADED', 'There is no downloaded update to install.'],
    ['UPDATE_CHECK_FAILED', 'The update check failed.'],
    ['UPDATE_DOWNLOAD_FAILED', 'The update download failed.'],
    ['UPDATE_INSTALL_UNSUPPORTED', 'Installing updates is not supported on this build yet.'],
  ] as const)('maps %s to a fixed message', async (code: UpdateErrorCode, message) => {
    const updater = createFake()
    vi.mocked(updater.check).mockRejectedValue(new UpdaterError(code, 'secret network details'))
    expect(await request(updater, 'check')).toEqual({ ok: false, error: { code, message } })
  })
  it('validates the feed request before reading it', async () => {
    const updater = createFake()
    expect(await request(updater, 'get-feed', {})).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(await request(updater, 'get-feed', undefined, 'https://evil.example')).toMatchObject({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER' },
    })
    expect(updater.getFeed).not.toHaveBeenCalled()
    expect(await request(updater, 'get-feed')).toEqual({
      ok: true,
      data: { configured: true, host: 'updates.example.com' },
    })
  })
  it('hides unexpected failures via the guard', async () => {
    const updater = createFake()
    vi.mocked(updater.check).mockRejectedValue(new Error('secret path'))
    expect(await guardIpcHandlerAsync<unknown>(() => request(updater, 'check'))).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
  })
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
  // The entry point is excluded from coverage, so its wiring is pinned as source text.
  it('wires the env override or GitHub release resolver into the updater', () => {
    const source = readFileSync(resolve('src/main/index.ts'), 'utf8')
    expect(source).toMatch(/process\.env\.NEXUUS_UPDATE_FEED_URL/)
    expect(source).toMatch(/resolveFeed:\s*\(channel,\s*version\)\s*=>/)
    expect(source).toContain('createGitHubReleaseSource()')
    expect(source).toContain('feedHost: UPDATE_FEED_HOST')
    expect(source).not.toContain('feedUrl: resolveUpdateFeedUrl(')
  })
  it('maps rollback failures and returns the state after a successful rollback', async () => {
    const updater = createFake()
    vi.mocked(updater.rollback).mockRejectedValueOnce(
      new UpdaterError('ROLLBACK_FAILED', 'installer missing'),
    )
    expect(await request(updater, 'rollback')).toEqual({
      ok: false,
      error: {
        code: 'ROLLBACK_FAILED',
        message: 'The rollback failed. The current version keeps running.',
      },
    })
    expect(await request(updater, 'rollback')).toEqual({
      ok: true,
      data: { status: 'idle', version: null },
    })
  })
})
