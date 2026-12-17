// @vitest-environment node
// #61: rollback to the previous working version against a two-version feed stub.
import { describe, expect, it, vi } from 'vitest'
import { createUpdater, UpdaterError, versionedFeedUrl } from './updater'

const FEED = 'https://updates.example.com/'
const VERSIONS: Record<string, string> = {
  [FEED]: '2.0.0',
  [`${FEED}1.0.0/`]: '1.0.0',
}

/** A feed stub that serves one version per URL path, like a real release layout. */
const twoVersionEngine = (initial: string) => {
  let current = initial
  let feed = ''
  let pending: string | null = null
  const downgradesDuringCheck: boolean[] = []
  const engine = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    allowDowngrade: false,
    setFeedURL: vi.fn((url: string) => {
      feed = url
    }),
    checkForUpdates: vi.fn(async () => {
      downgradesDuringCheck.push(engine.allowDowngrade)
      const version = VERSIONS[feed]
      if (!version) throw new Error(`404 ${feed}`)
      return { isUpdateAvailable: version !== current, updateInfo: { version } }
    }),
    downloadUpdate: vi.fn(async () => {
      pending = VERSIONS[feed] ?? null
      return ['artifact']
    }),
    quitAndInstall: vi.fn(() => {
      if (pending) current = pending
      pending = null
    }),
  }
  return { engine, downgradesDuringCheck, current: () => current }
}

const setup = (options: { previous?: string | null; installSupported?: boolean } = {}) => {
  const stub = twoVersionEngine('1.0.0')
  const updater = createUpdater(stub.engine, {
    feedUrl: FEED,
    ...(options.installSupported === undefined
      ? {}
      : { installSupported: options.installSupported }),
    getChannel: () => 'alpha',
    setChannel: vi.fn(),
    getPreviousVersion: () => options.previous ?? null,
  })
  return { ...stub, updater }
}

const installLatest = async (updater: ReturnType<typeof setup>['updater']) => {
  await updater.check()
  await updater.download()
  updater.install()
}

describe('rollback feed address', () => {
  it.each([
    ['https://updates.example.com/', '1.0.0', 'https://updates.example.com/1.0.0/'],
    ['https://updates.example.com/feed', '1.0.0', 'https://updates.example.com/feed/1.0.0/'],
    [
      'https://updates.example.com/feed/',
      '1.0.0+build',
      'https://updates.example.com/feed/1.0.0%2Bbuild/',
    ],
  ])('pins %s to %s', (feed, version, expected) => {
    expect(versionedFeedUrl(feed, version)).toBe(expected)
  })

  it.each(['..', '../2.0.0', '1.0.0/../..', '1.0.0/2.0.0', 'latest'])(
    'refuses %s as a path',
    (version) => {
      expect(() => versionedFeedUrl(FEED, version)).toThrow(UpdaterError)
    },
  )
})

describe('rollback', () => {
  it('installs the previous version after updating, reusing check/download/install', async () => {
    const { updater, engine, downgradesDuringCheck, current } = setup({ previous: '1.0.0' })
    await installLatest(updater)
    expect(current()).toBe('2.0.0')
    expect(engine.quitAndInstall).toHaveBeenCalledOnce()

    expect(await updater.rollback()).toEqual({ status: 'idle', version: null })

    expect(engine.setFeedURL).toHaveBeenLastCalledWith('https://updates.example.com/1.0.0/')
    expect(downgradesDuringCheck).toEqual([false, true])
    expect(engine.allowDowngrade).toBe(false)
    expect(engine.quitAndInstall).toHaveBeenCalledTimes(2)
    expect(current()).toBe('1.0.0')
    expect(updater.getFeed()).toEqual({
      configured: true,
      host: 'updates.example.com',
      previousVersion: '1.0.0',
    })
  })

  it.each(['configured URL', 'resolved release'] as const)(
    'rejects stale rollback metadata from a %s before exposing or downloading it',
    async (mode) => {
      const { engine } = twoVersionEngine('1.0.0')
      const resolveFeed = vi.fn(async (_channel, version?: string) =>
        version ? `${FEED}${version}/` : FEED,
      )
      const updater = createUpdater(engine, {
        ...(mode === 'configured URL' ? { feedUrl: FEED } : { resolveFeed }),
        getChannel: () => 'alpha',
        setChannel: vi.fn(),
        getPreviousVersion: () => '1.0.0',
      })
      const before = await updater.check()
      expect(before).toEqual({ status: 'available', version: '2.0.0' })

      engine.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: '3.0.0' },
      })
      await expect(updater.rollback()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED' })
      expect(engine.setFeedURL).toHaveBeenLastCalledWith(`${FEED}1.0.0/`)
      if (mode === 'resolved release')
        expect(resolveFeed).toHaveBeenLastCalledWith('alpha', '1.0.0')
      expect(engine.downloadUpdate).not.toHaveBeenCalled()
      expect(engine.quitAndInstall).not.toHaveBeenCalled()
      expect(engine.allowDowngrade).toBe(false)
      expect(updater.getState()).toEqual({ status: 'idle', version: null })
      await expect(updater.download()).rejects.toMatchObject({ code: 'NO_UPDATE_AVAILABLE' })
      expect(engine.downloadUpdate).not.toHaveBeenCalled()
      expect(engine.checkForUpdates).toHaveBeenCalledTimes(2)

      // The temporary rollback pin must not affect the next ordinary check.
      expect(await updater.check()).toEqual(before)
      expect(engine.setFeedURL).toHaveBeenLastCalledWith(FEED)
      await expect(updater.download()).resolves.toEqual({ ...before, status: 'downloaded' })
    },
  )

  it.each(['available', 'downloaded'] as const)(
    'invalidates a prior %s selection if a matching rollback fails to download',
    async (priorStatus) => {
      const { updater, engine } = setup({ previous: '1.0.0' })
      expect(await updater.check()).toMatchObject({ status: 'available', version: '2.0.0' })
      if (priorStatus === 'downloaded') await updater.download()
      engine.downloadUpdate.mockClear()
      engine.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: '1.0.0' },
      })
      engine.downloadUpdate.mockRejectedValueOnce(new Error('Temporary download failure'))
      await expect(updater.rollback()).rejects.toMatchObject({ code: 'UPDATE_DOWNLOAD_FAILED' })
      expect(engine.downloadUpdate).toHaveBeenCalledTimes(1)
      expect(engine.quitAndInstall).not.toHaveBeenCalled()
      expect(engine.allowDowngrade).toBe(false)
      expect(updater.getState()).toEqual({ status: 'idle', version: null })
      await expect(updater.download()).rejects.toMatchObject({ code: 'NO_UPDATE_AVAILABLE' })
      expect(() => updater.install()).toThrow('No update downloaded')
      expect(engine.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(await updater.check()).toEqual({ status: 'available', version: '2.0.0' })
      expect(await updater.download()).toEqual({ status: 'downloaded', version: '2.0.0' })
    },
  )

  it('preserves a prior downloaded selection if rollback fails before reconfiguring the engine', async () => {
    const { engine } = twoVersionEngine('1.0.0')
    const resolver = vi.fn(async () => FEED)
    const updater = createUpdater(engine, {
      resolveFeed: resolver,
      getChannel: () => 'alpha',
      setChannel: vi.fn(),
      getPreviousVersion: () => '1.0.0',
    })
    await updater.check()
    const downloaded = await updater.download()
    resolver.mockRejectedValueOnce(new Error('Feed unavailable'))
    await expect(updater.rollback()).rejects.toMatchObject({ code: 'UPDATE_CHECK_FAILED' })
    expect(updater.getState()).toBe(downloaded)
    expect(engine.setFeedURL).toHaveBeenCalledOnce()
    expect(engine.allowDowngrade).toBe(false)
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })

  it('is offered only when a previous version is recorded', async () => {
    const { updater, engine } = setup()
    expect(updater.getFeed()).toEqual({ configured: true, host: 'updates.example.com' })
    await expect(updater.rollback()).rejects.toMatchObject({ code: 'NO_ROLLBACK_AVAILABLE' })
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })

  it('refuses an unsafe recorded version before touching the feed', async () => {
    const { updater, engine } = setup({ previous: '../2.0.0' })
    expect(updater.getFeed()).toEqual({ configured: true, host: 'updates.example.com' })
    await expect(updater.rollback()).rejects.toMatchObject({ code: 'NO_ROLLBACK_AVAILABLE' })
    expect(engine.setFeedURL).not.toHaveBeenCalled()
  })

  it('refuses rollback when installs are unsupported (unsigned macOS)', async () => {
    const { updater, engine } = setup({ previous: '1.0.0', installSupported: false })
    await expect(updater.rollback()).rejects.toMatchObject({
      code: 'UPDATE_INSTALL_UNSUPPORTED',
    })
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
  })

  it('a failed rollback keeps the current version and restores the prior state', async () => {
    const { updater, engine, current } = setup({ previous: '1.0.0' })
    await installLatest(updater)
    engine.downloadUpdate.mockRejectedValueOnce(new Error('sha512 mismatch'))
    await expect(updater.rollback()).rejects.toMatchObject({ code: 'UPDATE_DOWNLOAD_FAILED' })
    expect(current()).toBe('2.0.0')
    expect(engine.quitAndInstall).toHaveBeenCalledOnce()
    expect(engine.allowDowngrade).toBe(false)
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })

  it('an install failure surfaces ROLLBACK_FAILED and leaves the version running', async () => {
    const { updater, engine, current } = setup({ previous: '1.0.0' })
    await installLatest(updater)
    engine.quitAndInstall.mockImplementationOnce(() => {
      throw new Error('installer missing')
    })
    await expect(updater.rollback()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED' })
    expect(current()).toBe('2.0.0')
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })
})
