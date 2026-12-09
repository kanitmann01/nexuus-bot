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
