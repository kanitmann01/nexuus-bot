// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { parseAppUpdateUrl, resolveUpdateFeedUrl } from './feed-url'

const BAKED = 'https://kanitmann01.github.io/nexuus-bot/updates/'
// The shape electron-builder writes for an installer target.
const GENERATED = [
  'provider: generic',
  `url: ${BAKED}`,
  'updaterCacheDirName: nexuus-bot-updater',
  '',
].join('\n')
// The shape committed as build/app-update.yml for the unconfigured --dir build.
const MANUAL = 'updaterCacheDirName: nexuus-bot-updater\n'

const resolve = (overrides: Partial<Parameters<typeof resolveUpdateFeedUrl>[0]> = {}) =>
  resolveUpdateFeedUrl({
    env: {},
    isPackaged: true,
    resourcesPath: '/resources',
    readFile: () => GENERATED,
    ...overrides,
  })

describe('app-update.yml url parsing', () => {
  it('reads the url of the generated file and reports none for the cache-name-only file', () => {
    expect(parseAppUpdateUrl(GENERATED)).toBe(BAKED)
    expect(parseAppUpdateUrl(MANUAL)).toBeUndefined()
  })

  it('strips quotes and ignores comments, blank values and indented keys', () => {
    expect(parseAppUpdateUrl(`url: "${BAKED}"\n`)).toBe(BAKED)
    expect(parseAppUpdateUrl(`url:   ${BAKED}   \n`)).toBe(BAKED)
    expect(parseAppUpdateUrl(`# url: ${BAKED}\nurl:\n`)).toBeUndefined()
    expect(parseAppUpdateUrl(`  url: ${BAKED}\n`)).toBeUndefined()
    expect(parseAppUpdateUrl('')).toBeUndefined()
  })
})

describe('update feed precedence', () => {
  it('lets NEXUUS_UPDATE_FEED_URL win over the baked URL in a packaged build', () => {
    const readFile = vi.fn(() => GENERATED)
    expect(
      resolve({
        env: { NEXUUS_UPDATE_FEED_URL: 'https://127.0.0.1:8443/' },
        readFile,
      }),
    ).toBe('https://127.0.0.1:8443/')
    expect(readFile).not.toHaveBeenCalled()
  })

  it('uses the baked URL only when packaged', () => {
    expect(resolve()).toBe(BAKED)
    expect(resolve({ isPackaged: false })).toBeUndefined()
  })

  it('is unconfigured in a dev build without the override', () => {
    expect(resolve({ isPackaged: false, env: {} })).toBeUndefined()
  })

  it('treats an empty override as unset: baked URL when packaged, unconfigured in dev', () => {
    expect(resolve({ env: { NEXUUS_UPDATE_FEED_URL: '   ' } })).toBe(BAKED)
    expect(resolve({ isPackaged: false, env: { NEXUUS_UPDATE_FEED_URL: '' } })).toBeUndefined()
  })

  it('fails closed to unconfigured when app-update.yml is missing or unreadable', () => {
    expect(
      resolve({
        readFile: () => {
          throw new Error('ENOENT')
        },
      }),
    ).toBeUndefined()
  })

  it('fails closed to unconfigured when app-update.yml has no url', () => {
    expect(resolve({ readFile: () => MANUAL })).toBeUndefined()
  })

  it('reads app-update.yml from the resources directory of the packaged app', () => {
    const readFile = vi.fn((_path: string) => GENERATED)
    resolve({ resourcesPath: 'C:/app/resources', readFile })
    const path = readFile.mock.calls[0]?.[0] ?? ''
    expect(path.replaceAll('\\', '/')).toBe('C:/app/resources/app-update.yml')
  })
})
