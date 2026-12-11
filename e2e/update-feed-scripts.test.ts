// @vitest-environment node
// Unit tests for the release-feed scripts: the network and gh calls stay in the
// scripts, the rewriting and validation they do on channel metadata is tested here.
import { describe, expect, it } from 'vitest'
// The release scripts are plain .mjs run by node, with no type declarations;
// their exported helpers are exercised here, the gh and network calls are not.
// @ts-expect-error - untyped .mjs script
import * as buildUpdateFeed from '../scripts/build-update-feed.mjs'
// @ts-expect-error - untyped .mjs script
import * as checkRelease from '../scripts/check-release.mjs'

const {
  assertPublishedArtifacts,
  channelVersion,
  feedDirectory,
  releaseDownloadBase,
  rewriteChannelMetadata,
} = buildUpdateFeed
const { channelProblems, feedUrl } = checkRelease

const TAG = 'v0.2.0-alpha.2'
const BASE = releaseDownloadBase(TAG)
const CHANNEL = [
  'version: 0.2.0-alpha.2',
  'files:',
  '  - url: Nexuus-Setup-0.2.0-alpha.2.exe',
  '    sha512: abc',
  '    size: 10',
  'path: Nexuus-Setup-0.2.0-alpha.2.exe',
  'sha512: abc',
  '',
].join('\n')
const ASSETS = [{ name: 'Nexuus-Setup-0.2.0-alpha.2.exe', size: 10 }]
const CHECK = { assets: ASSETS, expectedVersion: '0.2.0-alpha.2', downloadBase: BASE }
// The shape electron-builder now writes: explicit artifact names without
// spaces, matching what GitHub publishes.
const REAL_CHANNEL = [
  'version: 0.2.0-alpha.2',
  'files:',
  '  - url: Nexuus.Bot.Setup.0.2.0-alpha.2.exe',
  '    sha512: abc',
  '    size: 10',
  '  - url: Nexuus.Bot-0.2.0-alpha.2-x64-mac.zip',
  '    sha512: def',
  '    size: 20',
  'path: Nexuus.Bot.Setup.0.2.0-alpha.2.exe',
  'sha512: abc',
  '',
].join('\n')

describe('build-update-feed rewriting', () => {
  it('rewrites a relative artifact url to the release download url and keeps hashes', () => {
    const rewritten = rewriteChannelMetadata(CHANNEL, TAG)
    expect(rewritten).toContain(`  - url: ${BASE}/Nexuus-Setup-0.2.0-alpha.2.exe`)
    expect(rewritten).toContain('sha512: abc')
    expect(rewritten).toContain('size: 10')
    // path is the legacy fallback electron-updater ignores when files exist.
    expect(rewritten).toContain('path: Nexuus-Setup-0.2.0-alpha.2.exe')
  })

  it('keeps absolute urls unchanged so a redeploy is idempotent', () => {
    const once = rewriteChannelMetadata(CHANNEL, TAG)
    expect(rewriteChannelMetadata(once, TAG)).toBe(once)
  })

  it('fails loudly when a channel file has no artifact urls', () => {
    expect(() => rewriteChannelMetadata('version: 1.0.0\nfiles: []\n', TAG)).toThrow(
      /No "- url:" entries/,
    )
  })

  it('reads the version from the channel file and refuses one without it', () => {
    expect(channelVersion(CHANNEL, TAG)).toBe('0.2.0-alpha.2')
    expect(() => channelVersion('files: []\n', TAG)).toThrow(/No version/)
  })

  it('rewrites the real channel-file shape to its exact release asset URLs', () => {
    const rewritten = rewriteChannelMetadata(REAL_CHANNEL, TAG)
    expect(rewritten).toContain(`  - url: ${BASE}/Nexuus.Bot.Setup.0.2.0-alpha.2.exe`)
    expect(rewritten).toContain(`  - url: ${BASE}/Nexuus.Bot-0.2.0-alpha.2-x64-mac.zip`)
    expect(rewritten).not.toContain('%20')
  })

  it('fails when a rewritten URL names an asset the release does not publish', () => {
    const assets = ['Nexuus.Bot.Setup.0.2.0-alpha.2.exe']
    expect(() =>
      assertPublishedArtifacts(
        rewriteChannelMetadata(REAL_CHANNEL, TAG),
        assets,
        'alpha-mac.yml for v0.2.0-alpha.2',
      ),
    ).toThrow(
      /alpha-mac\.yml for v0\.2\.0-alpha\.2 references Nexuus\.Bot-0\.2\.0-alpha\.2-x64-mac\.zip/,
    )
  })

  it('keeps the feed directory in step with the configured base URL', () => {
    const dir = feedDirectory('https://kanitmann01.github.io/nexuus-bot/updates/')
    expect(dir.replaceAll('\\', '/')).toBe('site/updates')
    // A host or path change must fail loudly instead of deploying elsewhere.
    expect(() => feedDirectory('https://example.invalid/updates/')).toThrow(/not under/)
    expect(() => feedDirectory('https://example.invalid/nexuus-bot/updates/')).toThrow(/not under/)
    expect(() => feedDirectory('https://kanitmann01.github.io/nexuus-bot/')).toThrow(
      /Pages site root/,
    )
  })
})

describe('check-release feed validation', () => {
  it('accepts a channel file whose urls and sizes match the release assets', () => {
    const source = rewriteChannelMetadata(CHANNEL, TAG)
    expect(channelProblems(source, CHECK)).toEqual([])
  })

  it('rejects a version that is not the release version', () => {
    const source = rewriteChannelMetadata(CHANNEL.replace('0.2.0-alpha.2', '0.2.0-alpha.1'), TAG)
    expect(channelProblems(source, CHECK)).toContain(
      'version must be 0.2.0-alpha.2, got 0.2.0-alpha.1',
    )
  })

  it('rejects a relative artifact url', () => {
    expect(channelProblems(CHANNEL, CHECK)).toEqual([
      `artifact URL is not under ${BASE}/: Nexuus-Setup-0.2.0-alpha.2.exe`,
    ])
  })

  it('rejects an absolute url outside the release download path', () => {
    const source = CHANNEL.replace(
      'url: Nexuus-Setup-0.2.0-alpha.2.exe',
      'url: https://example.com/Nexuus-Setup-0.2.0-alpha.2.exe',
    )
    expect(channelProblems(source, CHECK)).toEqual([
      `artifact URL is not under ${BASE}/: https://example.com/Nexuus-Setup-0.2.0-alpha.2.exe`,
    ])
  })

  it('rejects an artifact the release does not publish', () => {
    const source = rewriteChannelMetadata(CHANNEL, TAG).replaceAll(
      'Nexuus-Setup-0.2.0-alpha.2.exe',
      'Nexuus-Setup-9.9.9.exe',
    )
    expect(channelProblems(source, CHECK)).toContain(
      'artifact Nexuus-Setup-9.9.9.exe is not a release asset',
    )
  })

  it('rejects a size that does not match the release asset', () => {
    const source = rewriteChannelMetadata(CHANNEL, TAG).replace('size: 10', 'size: 11')
    expect(channelProblems(source, CHECK)).toContain(
      'artifact Nexuus-Setup-0.2.0-alpha.2.exe size 11 does not match the release asset 10',
    )
  })

  it('rejects a missing size instead of letting it pass', () => {
    const source = rewriteChannelMetadata(CHANNEL, TAG).replace('    size: 10\n', '')
    expect(channelProblems(source, CHECK)).toContain(
      'artifact Nexuus-Setup-0.2.0-alpha.2.exe has no size to compare with the release asset',
    )
  })

  it('resolves feed paths without losing a segment to a missing trailing slash', () => {
    expect(feedUrl('https://example.com/updates', 'alpha.yml')).toBe(
      'https://example.com/updates/alpha.yml',
    )
    expect(feedUrl('https://example.com/updates/', '0.2.0/alpha.yml')).toBe(
      'https://example.com/updates/0.2.0/alpha.yml',
    )
  })
})
