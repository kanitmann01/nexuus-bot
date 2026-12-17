import { describe, expect, it, vi } from 'vitest'
import { createUpdater, normalizeReleaseDate, normalizeReleaseNotes } from './updater'

const setup = (
  feedUrl: string | undefined = 'https://updates.example.com/',
  installSupported = true,
) => {
  const engine = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => ({
      isUpdateAvailable: true,
      updateInfo: { version: '1.2.3', releaseNotes: '<b>notes</b>', releaseDate: '2026-12-08' },
    })),
    downloadUpdate: vi.fn(async () => ['file']),
    quitAndInstall: vi.fn(),
  }
  return {
    engine,
    updater: createUpdater(engine, {
      feedUrl,
      installSupported,
      getChannel: () => 'alpha',
      setChannel: vi.fn(),
    }),
  }
}

describe('release normalization', () => {
  it('handles notes and dates', () => {
    expect(normalizeReleaseNotes('hi')).toBe('hi')
    expect(normalizeReleaseNotes([{ version: '1', note: 'first' }, { note: 'second' }])).toBe(
      '1: first\n\nsecond',
    )
    for (const value of [null, undefined, '  ', 4])
      expect(normalizeReleaseNotes(value)).toBeUndefined()
    expect(normalizeReleaseNotes('x'.repeat(4001))).toBe(`${'x'.repeat(3999)}…`)
    expect(normalizeReleaseDate(new Date('2026-12-08'))).toBe('2026-12-08T00:00:00.000Z')
    expect(normalizeReleaseDate('2026-12-08')).toBe('2026-12-08T00:00:00.000Z')
    for (const value of [null, undefined, new Date('invalid'), 'invalid'])
      expect(normalizeReleaseDate(value)).toBeUndefined()
  })
})

describe('updater 60', () => {
  it('preserves metadata and a downloaded update on another check', async () => {
    const { updater, engine } = setup()
    expect(await updater.check()).toEqual({
      status: 'available',
      version: '1.2.3',
      releaseNotes: '<b>notes</b>',
      releaseDate: '2026-12-08T00:00:00.000Z',
    })
    const downloaded = await updater.download()
    expect(downloaded).toMatchObject({ status: 'downloaded', releaseNotes: '<b>notes</b>' })
    expect(await updater.check()).toEqual(downloaded)
    expect(engine.checkForUpdates).toHaveBeenCalledOnce()
  })
  it('refuses unsupported installs without altering state', async () => {
    const { updater, engine } = setup('https://example.com/', false)
    await updater.check()
    await updater.download()
    expect(() => updater.install()).toThrow(
      expect.objectContaining({ code: 'UPDATE_INSTALL_UNSUPPORTED' }),
    )
    expect(updater.getState().status).toBe('downloaded')
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })
  it('reports the host and local capability without contacting the feed', () => {
    const { updater, engine } = setup('https://user:pass@example.com:123/path?token=secret')
    expect(updater.getFeed()).toEqual({
      configured: true,
      host: 'example.com:123',
      installSupported: true,
    })
    expect(engine.setFeedURL).not.toHaveBeenCalled()
    expect(setup('').updater.getFeed()).toEqual({
      configured: false,
      host: null,
      installSupported: true,
    })
    expect(setup('not a url').updater.getFeed()).toEqual({
      configured: false,
      host: null,
      installSupported: true,
    })
  })
  it('refuses concurrent operations', async () => {
    const { updater, engine } = setup()
    let resolve!: (value: Awaited<ReturnType<typeof engine.checkForUpdates>>) => void
    engine.checkForUpdates.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const pending = updater.check()
    await expect(updater.check()).rejects.toMatchObject({ code: 'UPDATE_IN_PROGRESS' })
    await expect(updater.download()).rejects.toMatchObject({ code: 'UPDATE_IN_PROGRESS' })
    expect(() => updater.setChannel('stable')).toThrow(
      expect.objectContaining({ code: 'UPDATE_IN_PROGRESS' }),
    )
    resolve({
      isUpdateAvailable: true,
      updateInfo: { version: '2', releaseNotes: '', releaseDate: 'invalid' },
    })
    expect(await pending).toEqual({ status: 'available', version: '2' })
  })
  it('reports expected failures as codes', async () => {
    const { updater, engine } = setup()
    await expect(updater.download()).rejects.toMatchObject({ code: 'NO_UPDATE_AVAILABLE' })
    expect(() => updater.install()).toThrow(
      expect.objectContaining({ code: 'NO_UPDATE_DOWNLOADED' }),
    )
    engine.checkForUpdates.mockRejectedValueOnce(new Error('private'))
    await expect(updater.check()).rejects.toMatchObject({ code: 'UPDATE_CHECK_FAILED' })
    await updater.check()
    engine.downloadUpdate.mockRejectedValueOnce(new Error('private'))
    await expect(updater.download()).rejects.toMatchObject({ code: 'UPDATE_DOWNLOAD_FAILED' })
    const absent = setup('')
    await expect(absent.updater.check()).rejects.toMatchObject({ code: 'UPDATE_NOT_CONFIGURED' })
    const insecure = setup('http://example.com')
    await expect(insecure.updater.check()).rejects.toMatchObject({ code: 'UPDATE_FEED_INSECURE' })
  })
})
