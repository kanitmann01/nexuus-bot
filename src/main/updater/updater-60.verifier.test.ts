// @vitest-environment node
// Independent verifier tests for #60 (written from spec-60-interfaces.md, not the implementation).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { ipcErrorCodeSchema, updateStateSchema } from '../../shared/ipc-contract'
import { isInstallSupported } from '../../shared/update-platform'
import { handleUpdaterRequest, registerIpcHandlers } from '../ipc'
import { createUpdater, normalizeReleaseDate, normalizeReleaseNotes, UpdaterError } from './updater'

const root = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

type Info = { version: string; releaseNotes?: unknown; releaseDate?: unknown }
const setup = (
  info: Info = { version: '2.0.0' },
  feedUrl = 'https://updates.example.com/feed/',
) => {
  const engine = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: info })),
    downloadUpdate: vi.fn(async () => ['x']),
    quitAndInstall: vi.fn(),
  }
  const updater = createUpdater(engine, {
    feedUrl,
    getChannel: () => 'alpha',
    setChannel: vi.fn(),
  }) // installSupported deliberately omitted: must default to true
  return { engine, updater }
}

describe('contract (verifier #60)', () => {
  it('appends the eight error codes in spec order after the existing codes', () => {
    const options = [...ipcErrorCodeSchema.options]
    // Appended ask codes are allowed after the update block; the block itself is append-only and ordered.
    const updateStart = options.indexOf('UPDATE_NOT_CONFIGURED')
    expect(updateStart).toBeGreaterThanOrEqual(0)
    expect(options.slice(updateStart, updateStart + 8)).toEqual([
      'UPDATE_NOT_CONFIGURED',
      'UPDATE_FEED_INSECURE',
      'UPDATE_IN_PROGRESS',
      'NO_UPDATE_AVAILABLE',
      'NO_UPDATE_DOWNLOADED',
      'UPDATE_CHECK_FAILED',
      'UPDATE_DOWNLOAD_FAILED',
      'UPDATE_INSTALL_UNSUPPORTED',
    ])
    // #39 added ASK_QUEUE_FULL (the other ask failures reuse MODEL_NOT_CONFIGURED / INVALID_PAYLOAD /
    // MODEL_*), so pin the whole set: the next ticket that adds a code gets a legible set diff.
    // #41 appended ACTION_UNAVAILABLE for a stale, mutated or replayed proposal.
    // #45 appended the MEMORY_* codes for the memory gate's typed rejections.
    expect([...options].sort()).toEqual(
      [
        'ACTION_UNAVAILABLE',
        'INVALID_PAYLOAD',
        'ASK_QUEUE_FULL',
        'UNTRUSTED_SENDER',
        'INTERNAL',
        'MEMORY_DUPLICATE',
        'MEMORY_INVALID',
        'MEMORY_NOT_ACTIVE',
        'MEMORY_NOT_FOUND',
        'MEMORY_UNAVAILABLE',
        'MODEL_NOT_CONFIGURED',
        'MODEL_TIMEOUT',
        'MODEL_UNAUTHORIZED',
        'MODEL_RATE_LIMITED',
        'MODEL_INVALID_RESPONSE',
        'MODEL_NETWORK',
        'MODEL_PROVIDER_ERROR',
        'WORKBOOK_NO_DATA_SOURCE',
        'WORKBOOK_FILE_MISSING',
        'WORKBOOK_INVALID',
        'UPDATE_NOT_CONFIGURED',
        'UPDATE_FEED_INSECURE',
        'UPDATE_IN_PROGRESS',
        'NO_UPDATE_AVAILABLE',
        'NO_UPDATE_DOWNLOADED',
        'UPDATE_CHECK_FAILED',
        'UPDATE_DOWNLOAD_FAILED',
        'UPDATE_INSTALL_UNSUPPORTED',
        'NO_ROLLBACK_AVAILABLE',
        'ROLLBACK_FAILED',
      ].sort(),
    )
    expect(new Set(options).size).toBe(options.length)
  })
  it('isInstallSupported is false only for darwin', () => {
    expect(isInstallSupported('darwin')).toBe(false)
    expect(isInstallSupported('win32')).toBe(true)
    expect(isInstallSupported('linux')).toBe(true)
  })
  it('state schema rejects notes over 4000 chars and accepts omitted fields', () => {
    expect(
      updateStateSchema.safeParse({
        status: 'available',
        version: '1',
        releaseNotes: 'x'.repeat(4001),
      }).success,
    ).toBe(false)
    expect(updateStateSchema.safeParse({ status: 'available', version: '1' }).success).toBe(true)
  })
})

describe('production wiring (verifier #60)', () => {
  it('index.ts passes isInstallSupported(process.platform) to createUpdater (D22 safety switch)', () => {
    // installSupported defaults to true inside createUpdater, so dropping this line would silently
    // re-enable the unsigned macOS install path and no other test would notice.
    const index = read('src/main/index.ts')
    expect(index).toMatch(/installSupported:\s*isInstallSupported\(process\.platform\)/)
  })
  it('registers every update channel and workbook:delta', () => {
    const channels: string[] = []
    const ipcMain = { handle: (channel: string) => channels.push(channel) } as unknown as IpcMain
    registerIpcHandlers(ipcMain, {
      appInfo: {},
      navigationTargets: { appFileUrl: 'file:///a', devServerUrl: undefined },
      listInbox: () => [],
    } as unknown as Parameters<typeof registerIpcHandlers>[1])
    for (const channel of [
      IPC_CHANNELS.workbookDelta,
      IPC_CHANNELS.updateState,
      IPC_CHANNELS.updateCheck,
      IPC_CHANNELS.updateDownload,
      IPC_CHANNELS.updateInstall,
      IPC_CHANNELS.updateGetChannel,
      IPC_CHANNELS.updateSetChannel,
      IPC_CHANNELS.updateGetFeed,
    ])
      expect(channels).toContain(channel)
  })
  it('update panel source has no timers, HTML injection or engine access', () => {
    const panel = read('src/renderer/src/update-panel.tsx')
    expect(panel).not.toMatch(
      /setTimeout|setInterval|dangerouslySetInnerHTML|innerHTML|electron-updater|ipcRenderer|autoUpdater/,
    )
  })
  it('updater.ts only has type imports (it is type-stripped into a temp dir by a protected test)', () => {
    const lines = read('src/main/updater/updater.ts')
      .split('\n')
      .filter((line) => /^\s*(import|export .* from)\b/.test(line))
    for (const line of lines) expect(line).toMatch(/^import type /)
    expect(read('src/main/updater/updater.ts')).not.toMatch(
      /\benum\b|\bnamespace\b|constructor\([^)]*(public|private|readonly|protected)\s/,
    )
  })
})

describe('updater semantics (verifier #60)', () => {
  it('defaults installSupported to true when the option is omitted', async () => {
    const { updater, engine } = setup()
    await updater.check()
    await updater.download()
    updater.install()
    expect(engine.quitAndInstall).toHaveBeenCalledOnce()
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })
  it('install that throws keeps the downloaded state', async () => {
    const { updater, engine } = setup()
    await updater.check()
    await updater.download()
    engine.quitAndInstall.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    expect(() => updater.install()).toThrow('boom')
    expect(updater.getState().status).toBe('downloaded')
  })
  it('wraps engine failures: raw message in .message, original as cause, state back to idle/available', async () => {
    const { updater, engine } = setup()
    const original = new Error('network down: /secret/path')
    engine.checkForUpdates.mockRejectedValueOnce(original)
    const failure = await updater.check().then(
      () => null,
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(UpdaterError)
    expect((failure as UpdaterError).code).toBe('UPDATE_CHECK_FAILED')
    expect((failure as UpdaterError).message).toBe('network down: /secret/path')
    expect((failure as UpdaterError).cause).toBe(original)
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
    await updater.check()
    const dl = new Error('sha512 mismatch')
    engine.downloadUpdate.mockRejectedValueOnce(dl)
    const dlFailure = await updater.download().then(
      () => null,
      (error: unknown) => error as UpdaterError,
    )
    expect(dlFailure?.code).toBe('UPDATE_DOWNLOAD_FAILED')
    expect(dlFailure?.cause).toBe(dl)
    expect(updater.getState().status).toBe('available')
  })
  it('inactive engine (null result) is UPDATE_CHECK_FAILED and returns to idle', async () => {
    const { updater, engine } = setup()
    engine.checkForUpdates.mockResolvedValueOnce(null as never)
    await expect(updater.check()).rejects.toMatchObject({ code: 'UPDATE_CHECK_FAILED' })
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })
  it.each([
    'https://h.example/feed?x=1',
    'https://h.example/feed?',
    'https://h.example/feed#frag',
    'https://h.example/feed#',
    'https://u:p@h.example/feed',
    'https://u@h.example/feed',
    'http://h.example/feed',
    'not a url',
    'ftp://h.example/',
  ])('rejects feed %s as UPDATE_FEED_INSECURE without touching the engine', async (feed) => {
    const { updater, engine } = setup({ version: '2' }, feed)
    await expect(updater.check()).rejects.toMatchObject({ code: 'UPDATE_FEED_INSECURE' })
    expect(engine.setFeedURL).not.toHaveBeenCalled()
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
  })
  it('a check never discards a downloaded update, even when the engine would fail', async () => {
    const { updater, engine } = setup({ version: '3', releaseNotes: 'n' })
    await updater.check()
    const downloaded = await updater.download()
    engine.checkForUpdates.mockRejectedValue(new Error('offline'))
    expect(await updater.check()).toBe(downloaded)
    expect(engine.checkForUpdates).toHaveBeenCalledOnce()
    expect(updater.getState()).toBe(downloaded)
  })
  it('omits absent release fields as keys (never null, never undefined-valued) through the whole flow', async () => {
    const { updater } = setup({ version: '2', releaseNotes: null, releaseDate: undefined })
    for (const state of [await updater.check(), await updater.download()]) {
      expect(Object.keys(state).sort()).toEqual(['status', 'version'])
      expect(state).not.toHaveProperty('releaseNotes')
      expect(state).not.toHaveProperty('releaseDate')
    }
  })
  it('carries both fields available -> downloading -> downloaded', async () => {
    const { updater, engine } = setup({
      version: '2',
      releaseNotes: [{ version: '2', note: 'a' }],
      releaseDate: new Date('2026-01-02T03:04:05Z'),
    })
    const extra = { releaseNotes: '2: a', releaseDate: '2026-01-02T03:04:05.000Z' }
    expect(await updater.check()).toEqual({ status: 'available', version: '2', ...extra })
    let during: unknown
    engine.downloadUpdate.mockImplementationOnce(async () => {
      during = updater.getState()
      return ['x']
    })
    expect(await updater.download()).toEqual({ status: 'downloaded', version: '2', ...extra })
    expect(during).toEqual({ status: 'downloading', version: '2', ...extra })
  })
  it('normalizes notes at the boundaries', () => {
    expect(normalizeReleaseNotes('x'.repeat(4000))).toBe('x'.repeat(4000))
    const long = normalizeReleaseNotes('x'.repeat(10000)) as string
    expect(long).toHaveLength(4000)
    expect(long.endsWith('…')).toBe(true)
    expect(
      updateStateSchema.safeParse({ status: 'available', version: '1', releaseNotes: long })
        .success,
    ).toBe(true)
    expect(
      normalizeReleaseNotes([{ version: '1' }, { note: '  ' }, null, 'str', { note: 5 }]),
    ).toBeUndefined()
    expect(
      normalizeReleaseNotes([
        { version: '1.0', note: 'a' },
        { version: '', note: 'b' },
      ]),
    ).toBe('1.0: a\n\nb')
    expect(normalizeReleaseNotes({ note: 'obj' })).toBeUndefined()
    expect(normalizeReleaseNotes('<script>alert(1)</script>')).toBe('<script>alert(1)</script>')
    expect(normalizeReleaseDate(Number.NaN)).toBeUndefined()
    expect(normalizeReleaseDate(1700000000000)).toBeUndefined()
    expect(normalizeReleaseDate('')).toBeUndefined()
  })
  it('getFeed never exposes userinfo, path or query and never touches the engine', () => {
    const { updater, engine } = setup(
      { version: '1' },
      'https://user:pw@feeds.example.com:8443/a/b?t=1#h',
    )
    expect(updater.getFeed()).toEqual({ configured: true, host: 'feeds.example.com:8443' })
    expect(engine.setFeedURL).not.toHaveBeenCalled()
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
  })
})

describe('IPC mapping (verifier #60)', () => {
  const run = (
    updater: ReturnType<typeof setup>['updater'],
    action: 'install' | 'set-channel' | 'download' | 'check',
    payload?: unknown,
  ) =>
    handleUpdaterRequest({
      updater,
      action,
      payload,
      senderUrl: 'file:///app/index.html',
      navigationTargets: { appFileUrl: 'file:///app/index.html', devServerUrl: undefined },
    })
  it('install without installSupported is refused in main with the fixed text, engine untouched', async () => {
    const engine = setup().engine
    const updater = createUpdater(engine, {
      feedUrl: 'https://u.example/',
      installSupported: false,
      getChannel: () => 'alpha',
      setChannel: vi.fn(),
    })
    await updater.check()
    await updater.download()
    expect(await run(updater, 'install')).toEqual({
      ok: false,
      error: {
        code: 'UPDATE_INSTALL_UNSUPPORTED',
        message: 'Installing updates is not supported on this build yet.',
      },
    })
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
    expect(updater.getState().status).toBe('downloaded')
  })
  it('a raw engine failure never reaches the envelope (check + download)', async () => {
    const { updater, engine } = setup()
    engine.checkForUpdates.mockRejectedValueOnce(new Error('ENOTFOUND /Users/me/secret'))
    const check = JSON.stringify(await run(updater, 'check'))
    expect(check).toContain('UPDATE_CHECK_FAILED')
    expect(check).not.toMatch(/ENOTFOUND|secret|Users/)
    await run(updater, 'check')
    engine.downloadUpdate.mockRejectedValueOnce(new Error('sha512 /tmp/leak'))
    const dl = JSON.stringify(await run(updater, 'download'))
    expect(dl).toContain('UPDATE_DOWNLOAD_FAILED')
    expect(dl).not.toMatch(/sha512|leak|tmp/)
  })
  it('set-channel during a check is UPDATE_IN_PROGRESS via the mapped envelope', async () => {
    const { updater, engine } = setup()
    let release!: () => void
    engine.checkForUpdates.mockReturnValueOnce(
      new Promise((done) => {
        release = () => done({ isUpdateAvailable: false, updateInfo: { version: '1' } })
      }),
    )
    const pending = updater.check()
    expect(await run(updater, 'set-channel', { channel: 'stable' })).toEqual({
      ok: false,
      error: { code: 'UPDATE_IN_PROGRESS', message: 'An update operation is already in progress.' },
    })
    release()
    await pending
  })
})
