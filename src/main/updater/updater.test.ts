import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createUpdater } from './updater'

const setup = () => {
  const engine = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => ({
      isUpdateAvailable: true,
      updateInfo: { version: '0.2.0-alpha.2' },
    })),
    downloadUpdate: vi.fn(async () => ['/tmp/update']),
    quitAndInstall: vi.fn(),
  }
  let channel: 'alpha' | 'stable' = 'alpha'
  const updater = createUpdater(engine, {
    feedUrl: 'https://updates.example.com/',
    getChannel: () => channel,
    setChannel: (value) => {
      channel = value
    },
  })
  return { engine, updater }
}

describe('updater', () => {
  it('does not check or install at startup, and requires an explicit install', async () => {
    const { engine, updater } = setup()
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
    expect(engine.autoDownload).toBe(false)
    expect(engine.autoInstallOnAppQuit).toBe(false)
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
    expect(() => updater.install()).toThrow()
    expect(await updater.check()).toEqual({ status: 'available', version: '0.2.0-alpha.2' })
    expect(engine.allowPrerelease).toBe(true)
    expect(await updater.download()).toEqual({ status: 'downloaded', version: '0.2.0-alpha.2' })
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
    updater.install()
    expect(engine.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('persists channel, resets state and rejects insecure feeds', async () => {
    const { engine, updater } = setup()
    updater.setChannel('stable')
    expect(updater.getChannel()).toBe('stable')
    expect(await updater.check()).toEqual({ status: 'not-available', version: null })
    expect(engine.allowPrerelease).toBe(false)
    const insecure = createUpdater(engine, {
      feedUrl: 'http://example.com',
      getChannel: () => 'alpha',
      setChannel: vi.fn(),
    })
    await expect(insecure.check()).rejects.toThrow('HTTPS')
  })

  it('reports an inactive updater as an error rather than no update', async () => {
    const { engine, updater } = setup()
    engine.checkForUpdates.mockResolvedValueOnce(null as never)
    await expect(updater.check()).rejects.toThrow('inactive')
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })

  it('preserves the downloaded update when installation throws', async () => {
    const { engine, updater } = setup()
    await updater.check()
    await updater.download()
    engine.quitAndInstall.mockImplementationOnce(() => {
      throw new Error('install failed')
    })
    expect(() => updater.install()).toThrow('install failed')
    expect(updater.getState()).toEqual({ status: 'downloaded', version: '0.2.0-alpha.2' })
    updater.install()
    expect(engine.quitAndInstall).toHaveBeenCalledTimes(2)
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })

  it('does not allow installation when download fails', async () => {
    const { engine, updater } = setup()
    engine.downloadUpdate.mockRejectedValueOnce(new Error('sha512 mismatch'))
    await updater.check()
    await expect(updater.download()).rejects.toThrow('sha512 mismatch')
    expect(() => updater.install()).toThrow()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })
})

// electron-updater (and the build toolchain) memoise through vendor/lazy-val; callers depend on
// receiving the very same promise on every read, so resolve it the way electron-updater does.
describe('vendored lazy-val as used by electron-updater', () => {
  const fromUpdater = createRequire(
    resolve(dirname(createRequire(import.meta.url).resolve('electron-updater')), 'x.js'),
  )
  const { Lazy } = fromUpdater('lazy-val') as {
    Lazy: new <T>(creator: () => T) => { value: T; readonly hasValue: boolean }
  }

  it('runs the creator once, returns the identical reference, and reports hasValue', () => {
    const creator = vi.fn(() => Promise.resolve({ publisherName: ['a'] }))
    const lazy = new Lazy(creator)
    expect(lazy.hasValue).toBe(false)
    expect(creator).not.toHaveBeenCalled()
    const first = lazy.value
    expect(lazy.hasValue).toBe(true)
    expect(lazy.value).toBe(first)
    expect(creator).toHaveBeenCalledTimes(1)

    const nullish = new Lazy(() => undefined)
    expect(nullish.value).toBeUndefined()
    expect(nullish.hasValue).toBe(true)
  })
})
