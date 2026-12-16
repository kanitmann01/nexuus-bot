// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createGitHubReleaseSource, type FetchLike, UPDATE_FEED_HOST } from './github-releases'

const asset = (version: string, name: string, repo = 'kanitmann01/nexuus-bot') => ({
  name,
  browser_download_url: `https://github.com/${repo}/releases/download/v${version}/${name}`,
})

const release = (
  version: string,
  overrides: Partial<{
    draft: boolean
    prerelease: boolean
    assets: ReturnType<typeof asset>[]
  }> = {},
) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: version.includes('-'),
  assets: [asset(version, 'alpha.yml'), asset(version, 'alpha-mac.yml')],
  ...overrides,
})

const source = (releases: unknown[]) => {
  const fetchRelease = vi.fn<FetchLike>(async () => ({
    ok: true,
    status: 200,
    json: async () => releases,
  }))
  return { fetchRelease, releases: createGitHubReleaseSource(fetchRelease) }
}

describe('GitHub release source', () => {
  it('resolves the newest alpha release asset directory without a token', async () => {
    const { fetchRelease, releases } = source([
      release('0.2.0', { prerelease: false }),
      release('0.2.0-alpha.2'),
      release('0.2.0-alpha.1'),
    ])
    expect(await releases.resolve('alpha')).toBe(
      'https://github.com/kanitmann01/nexuus-bot/releases/download/v0.2.0-alpha.2/',
    )
    expect(fetchRelease).toHaveBeenCalledOnce()
    expect(fetchRelease.mock.calls[0]?.[0]).toBe(
      'https://api.github.com/repos/kanitmann01/nexuus-bot/releases?per_page=100',
    )
    expect(JSON.stringify(fetchRelease.mock.calls[0]?.[1])).not.toMatch(/token|authorization/i)
    expect(UPDATE_FEED_HOST).toBe('github.com')
  })

  it('resolves only published stable releases for the stable channel', async () => {
    const { releases } = source([
      release('0.2.0-alpha.3'),
      release('0.1.2', { assets: [asset('0.1.2', 'latest.yml')] }),
      release('0.3.0', { draft: true }),
    ])
    expect(await releases.resolve('stable')).toBe(
      'https://github.com/kanitmann01/nexuus-bot/releases/download/v0.1.2/',
    )
  })

  it('pins a rollback to the exact previous release', async () => {
    const { releases } = source([release('0.2.0-alpha.2'), release('0.2.0-alpha.1')])
    expect(await releases.resolve('alpha', '0.2.0-alpha.1')).toBe(
      'https://github.com/kanitmann01/nexuus-bot/releases/download/v0.2.0-alpha.1/',
    )
  })

  it('does not accept metadata from another repository or another host', async () => {
    const wrongRepo = source([
      release('0.2.0-alpha.2', { assets: [asset('0.2.0-alpha.2', 'alpha.yml', 'evil/repo')] }),
    ])
    await expect(wrongRepo.releases.resolve('alpha')).rejects.toThrow('not a GitHub release')
    const wrongHost = source([
      release('0.2.0-alpha.2', {
        assets: [{ name: 'alpha.yml', browser_download_url: 'https://evil.example/alpha.yml' }],
      }),
    ])
    await expect(wrongHost.releases.resolve('alpha')).rejects.toThrow('not a GitHub release')
  })

  it('reports missing metadata instead of falling back to an older release', async () => {
    const { releases } = source([
      release('0.2.0-alpha.2', { assets: [] }),
      release('0.2.0-alpha.1'),
    ])
    await expect(releases.resolve('alpha')).rejects.toThrow('has no update metadata')
  })

  it('reports HTTP and malformed-response failures without inventing a feed', async () => {
    const failed = createGitHubReleaseSource(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }))
    await expect(failed.resolve('alpha')).rejects.toThrow('HTTP 503')
    const malformed = createGitHubReleaseSource(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ message: 'not an array' }),
    }))
    await expect(malformed.resolve('alpha')).rejects.toThrow('unexpected response')
  })

  it('reports when no release exists for the requested channel', async () => {
    const { releases } = source([release('0.2.0-alpha.1')])
    await expect(releases.resolve('stable')).rejects.toThrow('stable channel')
    await expect(releases.resolve('alpha', '9.9.9')).rejects.toThrow('9.9.9')
  })
})
