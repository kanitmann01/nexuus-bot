import { z } from 'zod'
import type { UpdateChannel } from '../../shared/ipc-contract'

export const UPDATE_REPOSITORY = { owner: 'kanitmann01', name: 'nexuus-bot' } as const
export const UPDATE_FEED_HOST = 'github.com'

const RELEASES_URL = `https://api.github.com/repos/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.name}/releases?per_page=100`
const DOWNLOAD_PATH = `/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.name}/releases/download/`
const VERSION =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(
    z.object({
      name: z.string(),
      browser_download_url: z.string(),
    }),
  ),
})
const releasesSchema = z.array(releaseSchema)
type Release = z.infer<typeof releaseSchema>

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
}>

export interface GitHubReleaseSource {
  resolve(channel: UpdateChannel, version?: string): Promise<string | undefined>
}

const versionOf = (tag: string): string | null => (VERSION.test(tag) ? tag.replace(/^v/, '') : null)

const metadataPattern = (channel: UpdateChannel): RegExp =>
  channel === 'alpha' ? /^alpha(?:-(?:mac|linux))?\.yml$/ : /^latest(?:-(?:mac|linux))?\.yml$/

const metadataBase = (release: Release, channel: UpdateChannel): string => {
  const asset = release.assets.find((candidate) => metadataPattern(channel).test(candidate.name))
  if (!asset) throw new Error(`Release ${release.tag_name} has no update metadata for ${channel}.`)
  let url: URL
  try {
    url = new URL(asset.browser_download_url)
  } catch {
    throw new Error('The release metadata URL is not valid.')
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== UPDATE_FEED_HOST ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith(DOWNLOAD_PATH)
  ) {
    throw new Error('The release metadata URL is not a GitHub release for this app.')
  }
  url.pathname = url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1)
  return url.toString()
}

/**
 * Resolves a channel, or one recorded rollback version, to the GitHub release
 * asset directory holding its update metadata. The app has no token: the fixed
 * repository is public and the updater still verifies each artifact's sha512.
 */
export const createGitHubReleaseSource = (
  fetchRelease: FetchLike = (input, init) => fetch(input, init),
): GitHubReleaseSource => ({
  resolve: async (channel, version) => {
    const response = await fetchRelease(RELEASES_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Nexuus-Bot',
      },
    })
    if (!response.ok) {
      throw new Error(`GitHub Releases answered HTTP ${response.status}.`)
    }
    const parsed = releasesSchema.safeParse(await response.json())
    if (!parsed.success) throw new Error('GitHub Releases returned an unexpected response.')
    const releases = parsed.data.filter(
      (release) => !release.draft && versionOf(release.tag_name) !== null,
    )
    if (version !== undefined) {
      if (!VERSION.test(version)) throw new Error('The rollback version is not valid.')
      const match = releases.find((release) => versionOf(release.tag_name) === version)
      if (!match) throw new Error(`No published release matches ${version}.`)
      return metadataBase(match, channel)
    }
    const match = releases.find((release) => {
      const parsedVersion = versionOf(release.tag_name)
      if (!parsedVersion) return false
      const prerelease = parsedVersion.includes('-')
      return channel === 'alpha'
        ? release.prerelease && prerelease
        : !release.prerelease && !prerelease
    })
    if (!match) throw new Error(`No published release is available for the ${channel} channel.`)
    return metadataBase(match, channel)
  },
})
