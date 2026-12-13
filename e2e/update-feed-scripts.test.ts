// @vitest-environment node
// Unit tests for the release-feed scripts: the network and gh calls stay in the
// scripts, the rewriting and validation they do on channel metadata is tested here.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
// The release scripts are plain .mjs run by node, with no type declarations;
// their exported helpers are exercised here, the gh and network calls are not.
// @ts-expect-error - untyped .mjs script
import * as buildUpdateFeed from '../scripts/build-update-feed.mjs'
// @ts-expect-error - untyped .mjs script
import * as checkRelease from '../scripts/check-release.mjs'
// @ts-expect-error - untyped .mjs script
import * as dirUpdate from '../scripts/reset-dir-app-update.mjs'

const {
  assertPublishedArtifacts,
  channelVersion,
  deployRelease,
  feedDirectory,
  releaseDownloadBase,
  rewriteChannelMetadata,
} = buildUpdateFeed
const { channelProblems, deployedFeedProblems, feedUrl } = checkRelease
const { resetDirAppUpdate } = dirUpdate

// The deployed-feed check derives the expected version from package.json, so a
// test of it must too: no test result may depend on that field's value.
const PACKAGE_VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version as string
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

// The real channel files from the release rehearsal (v0.2.0-alpha.1), so the
// tests pin the actual shape electron-builder writes, not an invented one.
const REAL_TAG = 'v0.2.0-alpha.1'
const REAL_BASE = releaseDownloadBase(REAL_TAG)
const REAL_ALPHA = `version: 0.2.0-alpha.1
files:
  - url: Nexuus.Bot.Setup.0.2.0-alpha.1.exe
    sha512: Z5wvEvyr7qhBVwVK8XnaoVzLZG5NI0U0dGgW6vojDHkAcFk/t3f3cbSZjKsl30ozQTCoGkDCmB8cmwZPaSsChQ==
    size: 131924633
path: Nexuus.Bot.Setup.0.2.0-alpha.1.exe
sha512: Z5wvEvyr7qhBVwVK8XnaoVzLZG5NI0U0dGgW6vojDHkAcFk/t3f3cbSZjKsl30ozQTCoGkDCmB8cmwZPaSsChQ==
releaseDate: '2026-12-11T23:09:59.128Z'
`
const REAL_ALPHA_MAC = `version: 0.2.0-alpha.1
files:
  - url: Nexuus.Bot-0.2.0-alpha.1-arm64-mac.zip
    sha512: 95JSecMc97UR2lXcvOv5K/YzQOfoZwSCp+QoSiwi+BOnPmmNnIXYqzwt7i36iygppVwKM3gUb7LsCZ3eYxplPA==
    size: 130538744
  - url: Nexuus.Bot-0.2.0-alpha.1-arm64.dmg
    sha512: 3gb4Y3wlfip4dxypFyXnRBuOkDjLdLNBfb6G318nkvdF8URppvv+c5+TlO/DS6LT6kZOr1IoGUceqyEdIuGXMA==
    size: 134636732
path: Nexuus.Bot-0.2.0-alpha.1-arm64-mac.zip
sha512: 95JSecMc97UR2lXcvOv5K/YzQOfoZwSCp+QoSiwi+BOnPmmNnIXYqzwt7i36iygppVwKM3gUb7LsCZ3eYxplPA==
releaseDate: '2026-12-11T23:09:42.557Z'
`
const REAL_ALPHA_LINUX = `version: 0.2.0-alpha.1
files:
  - url: Nexuus.Bot-0.2.0-alpha.1.AppImage
    sha512: 1lsxxMoopYmljDnEjdut4vOFSZ5ctgStWduYnVj+iaQUj5p11wyV/etOtMdAQtd9lvaB4YShFY5bNpNgd7Lrdg==
    size: 140170164
    blockMapSize: 148424
  - url: nexuus-bot_0.2.0-alpha.1_amd64.deb
    sha512: L0InNaDGYwCH3pNQBcEmLKe/0XnFpD1QHmSWkEZ2A6k5WC6N53ZkwPF8MnuZHNXq+gkDvxJjPnTYzgeJ8Cr8SQ==
    size: 112766180
path: Nexuus.Bot-0.2.0-alpha.1.AppImage
sha512: 1lsxxMoopYmljDnEjdut4vOFSZ5ctgStWduYnVj+iaQUj5p11wyV/etOtMdAQtd9lvaB4YShFY5bNpNgd7Lrdg==
releaseDate: '2026-12-11T23:09:07.995Z'
`
const REAL_CHANNELS: Record<string, string> = {
  'alpha.yml': REAL_ALPHA,
  'alpha-mac.yml': REAL_ALPHA_MAC,
  'alpha-linux.yml': REAL_ALPHA_LINUX,
}
// The assets the rehearsal published; only the installers carry a size the
// channel files can be compared with.
const REAL_ASSETS = [
  { name: 'Nexuus.Bot.Setup.0.2.0-alpha.1.exe', size: 131924633 },
  { name: 'Nexuus.Bot.Setup.0.2.0-alpha.1.exe.blockmap' },
  { name: 'Nexuus.Bot-0.2.0-alpha.1-arm64-mac.zip', size: 130538744 },
  { name: 'Nexuus.Bot-0.2.0-alpha.1-arm64-mac.zip.blockmap' },
  { name: 'Nexuus.Bot-0.2.0-alpha.1-arm64.dmg', size: 134636732 },
  { name: 'Nexuus.Bot-0.2.0-alpha.1-arm64.dmg.blockmap' },
  { name: 'Nexuus.Bot-0.2.0-alpha.1.AppImage', size: 140170164 },
  { name: 'nexuus-bot_0.2.0-alpha.1_amd64.deb', size: 112766180 },
  { name: 'LICENSE' },
  { name: 'THIRD-PARTY-NOTICES.md' },
  { name: 'SHA256SUMS' },
  { name: 'SHA256SUMS-windows.txt' },
  { name: 'SHA256SUMS-macos.txt' },
  { name: 'SHA256SUMS-linux.txt' },
  { name: 'sbom-windows.spdx.json' },
  { name: 'sbom-macos.spdx.json' },
  { name: 'sbom-linux.spdx.json' },
]
const REAL_CHECK = {
  assets: REAL_ASSETS,
  expectedVersion: '0.2.0-alpha.1',
  downloadBase: REAL_BASE,
}

const tempDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix))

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

  it('never rewrites a release-notes bullet that looks like an artifact entry', () => {
    const source = [
      'version: 0.2.0-alpha.2',
      'releaseNotes: |-',
      '  Fixed:',
      '  - url: https://example.com/notes',
      'files:',
      '  - url: Nexuus-Setup-0.2.0-alpha.2.exe',
      '    sha512: abc',
      '    size: 10',
      'path: Nexuus-Setup-0.2.0-alpha.2.exe',
      '  - url: after-the-files-section',
      '',
    ].join('\n')
    const rewritten = rewriteChannelMetadata(source, TAG)
    expect(rewritten).toContain('  - url: https://example.com/notes')
    expect(rewritten).toContain(`  - url: ${BASE}/Nexuus-Setup-0.2.0-alpha.2.exe`)
    expect(rewritten).toContain('  - url: after-the-files-section')
  })
})

describe('real channel files from the rehearsal', () => {
  it.each(Object.entries(REAL_CHANNELS))(
    'rewrites and validates %s against the real release assets',
    (name, source) => {
      const rewritten = rewriteChannelMetadata(source, REAL_TAG)
      for (const line of rewritten
        .split('\n')
        .filter((entry: string) => /^\s*-\s*url:/.test(entry))) {
        expect(line.trim()).toMatch(
          /^- url: https:\/\/github\.com\/kanitmann01\/nexuus-bot\/releases\/download\/v0\.2\.0-alpha\.1\/\S+$/,
        )
      }
      expect(() =>
        assertPublishedArtifacts(
          rewritten,
          REAL_ASSETS.map((asset) => asset.name),
          name,
        ),
      ).not.toThrow()
      expect(channelProblems(rewritten, REAL_CHECK)).toEqual([])
    },
  )
})

describe('deployRelease', () => {
  const options = (overrides: Record<string, unknown> = {}) => ({
    current: false,
    feedDir: tempDir('nexuus-feed-'),
    workDir: tempDir('nexuus-feed-work-'),
    downloadChannel: () => REAL_ALPHA,
    listAssets: () => REAL_ASSETS.map((asset) => asset.name),
    warn: vi.fn(),
    ...overrides,
  })

  it('writes the current release at the root and under its version', () => {
    const opts = options({ current: true })
    try {
      expect(deployRelease(REAL_TAG, opts)).toBe(true)
      expect(readFileSync(join(opts.feedDir, 'alpha.yml'), 'utf8')).toContain(REAL_BASE)
      expect(existsSync(join(opts.feedDir, '0.2.0-alpha.1', 'alpha.yml'))).toBe(true)
    } finally {
      rmSync(opts.feedDir, { recursive: true, force: true })
      rmSync(opts.workDir, { recursive: true, force: true })
    }
  })

  it('skips an older release that fails instead of aborting the deploy', () => {
    const opts = options({
      downloadChannel: () => {
        throw new Error('missing alpha.yml')
      },
    })
    try {
      expect(deployRelease('v0.1.0', opts)).toBe(false)
      expect(opts.warn).toHaveBeenCalledWith(expect.stringContaining('Skipping v0.1.0'))
    } finally {
      rmSync(opts.feedDir, { recursive: true, force: true })
      rmSync(opts.workDir, { recursive: true, force: true })
    }
  })

  it('rethrows a failure for the current release', () => {
    const opts = options({
      current: true,
      downloadChannel: () => {
        throw new Error('missing alpha.yml')
      },
    })
    try {
      expect(() => deployRelease(REAL_TAG, opts)).toThrow('missing alpha.yml')
    } finally {
      rmSync(opts.feedDir, { recursive: true, force: true })
      rmSync(opts.workDir, { recursive: true, force: true })
    }
  })
})

describe('feed directory', () => {
  it('keeps the feed directory in step with the configured base URL', () => {
    const dir = feedDirectory('https://kanitmann01.github.io/nexuus-bot/updates/')
    expect(dir.replaceAll('\\', '/')).toBe('site/updates')
    // A host, port, scheme or path change must fail loudly, not deploy elsewhere.
    expect(() => feedDirectory('http://kanitmann01.github.io/nexuus-bot/updates/')).toThrow(
      /not under/,
    )
    expect(() => feedDirectory('https://kanitmann01.github.io:8443/nexuus-bot/updates/')).toThrow(
      /not under/,
    )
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

  it('validates the rollback channel file with the same release assets', async () => {
    const base = 'https://kanitmann01.github.io/nexuus-bot/updates/'
    // Same version source as the script, with the rehearsal's shape and sizes.
    const version = PACKAGE_VERSION
    const tag = `v${version}`
    const downloadBase = releaseDownloadBase(tag)
    const assets = REAL_ASSETS.map((asset) => ({
      ...asset,
      name: asset.name.replaceAll('0.2.0-alpha.1', version),
    }))
    const rewritten = Object.fromEntries(
      Object.entries(REAL_CHANNELS).map(([name, source]) => [
        name,
        rewriteChannelMetadata(source.replaceAll('0.2.0-alpha.1', version), tag),
      ]),
    )
    const rollback = `${version}/alpha.yml`
    const pages: Record<string, string> = {
      ...rewritten,
      [rollback]: rewritten['alpha.yml'] as string,
    }
    const fetchFrom = (content: Record<string, string>) => async (url: string) => {
      const path = new URL(url).pathname.replace(new URL(base).pathname, '')
      if (!(path in content)) throw new Error('HTTP 404')
      return content[path] as string
    }
    expect(await deployedFeedProblems(base, assets, fetchFrom(pages))).toEqual([])

    pages[rollback] = (rewritten['alpha.yml'] as string).replace(
      downloadBase,
      'https://example.com',
    )
    const problems = await deployedFeedProblems(base, assets, fetchFrom(pages))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`${rollback}: artifact URL is not under`)

    expect(
      await deployedFeedProblems(
        base,
        assets,
        fetchFrom({ 'alpha.yml': REAL_ALPHA.replaceAll('0.2.0-alpha.1', version) }),
      ),
    ).toContain('alpha-mac.yml could not be fetched: HTTP 404')
  })
})

describe('dist:dir app-update reset', () => {
  it('replaces a generated url: file with the unconfigured one', () => {
    const root = tempDir('nexuus-dir-update-')
    try {
      const resources = join(root, 'win-unpacked', 'resources')
      mkdirSync(resources, { recursive: true })
      const target = join(resources, 'app-update.yml')
      writeFileSync(target, 'provider: generic\nurl: https://example.com/\n')
      expect(resetDirAppUpdate(root, 'win32')).toBe(target)
      const restored = readFileSync(target, 'utf8')
      expect(restored).not.toContain('url:')
      expect(restored).toContain('updaterCacheDirName: nexuus-bot-updater')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails loudly when the unpacked build is missing', () => {
    const root = tempDir('nexuus-dir-update-')
    try {
      expect(() => resetDirAppUpdate(root, 'win32')).toThrow(/No unpacked app-update.yml/)
      expect(() => resetDirAppUpdate(join(root, 'absent'), 'linux')).toThrow(
        /No unpacked app-update.yml/,
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
