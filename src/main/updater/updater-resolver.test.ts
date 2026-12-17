// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createUpdater } from './updater'

const setup = (
  resolveFeed: (channel: 'alpha' | 'stable', version?: string) => Promise<string | undefined>,
) => {
  const engine = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => ({
      isUpdateAvailable: true,
      updateInfo: { version: '0.2.0-alpha.2' },
    })),
    downloadUpdate: vi.fn(async () => ['artifact']),
    quitAndInstall: vi.fn(),
  }
  let currentVersion = '0.2.0-alpha.1'
  const updater = createUpdater(engine, {
    resolveFeed,
    feedHost: 'github.com',
    getChannel: () => 'alpha',
    setChannel: vi.fn(),
    getPreviousVersion: () => (currentVersion === '0.2.0-alpha.1' ? null : '0.2.0-alpha.1'),
  })
  return { engine, updater, updateCurrent: () => (currentVersion = '0.2.0-alpha.2') }
}

describe('updater with a release resolver', () => {
  it('reports the provider host before contact and resolves on check', async () => {
    const resolveFeed = vi.fn(async () => 'https://github.com/owner/repo/releases/download/v1/')
    const { engine, updater } = setup(resolveFeed)
    expect(updater.getFeed()).toEqual({ configured: true, host: 'github.com' })
    expect(resolveFeed).not.toHaveBeenCalled()
    expect(await updater.check()).toEqual({ status: 'available', version: '0.2.0-alpha.2' })
    expect(resolveFeed).toHaveBeenCalledWith('alpha', undefined)
    expect(engine.setFeedURL).toHaveBeenCalledWith(
      'https://github.com/owner/repo/releases/download/v1/',
    )
  })

  it('pins rollback to the recorded version through the resolver', async () => {
    const resolveFeed = vi.fn(async (_channel, version?: string) =>
      version
        ? `https://github.com/owner/repo/releases/download/v${version}/`
        : 'https://github.com/owner/repo/releases/download/v2/',
    )
    const { engine, updater, updateCurrent } = setup(resolveFeed)
    await updater.check()
    await updater.download()
    updater.install()
    updateCurrent()
    engine.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '0.2.0-alpha.1' },
    })
    await updater.rollback()
    expect(engine.setFeedURL).toHaveBeenLastCalledWith(
      'https://github.com/owner/repo/releases/download/v0.2.0-alpha.1/',
    )
    expect(resolveFeed).toHaveBeenLastCalledWith('alpha', '0.2.0-alpha.1')
    expect(updater.getFeed()).toEqual({
      configured: true,
      host: 'github.com',
      previousVersion: '0.2.0-alpha.1',
    })
  })

  it('fails with the typed insecure-feed error if the resolver returns plain HTTP', async () => {
    const { updater } = setup(async () => 'http://github.com/owner/repo/releases/download/v1/')
    await expect(updater.check()).rejects.toMatchObject({ code: 'UPDATE_FEED_INSECURE' })
  })

  it('reports an unresolved feed as not configured', async () => {
    const { updater } = setup(async () => undefined)
    await expect(updater.check()).rejects.toMatchObject({ code: 'UPDATE_NOT_CONFIGURED' })
  })
})
