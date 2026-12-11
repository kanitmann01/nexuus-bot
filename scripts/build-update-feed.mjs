// Builds the GitHub Pages update feed that the release workflow deploys.
//
// The site root serves the current release's channel metadata (the live check)
// and <version>/ serves the current plus the two previous prereleases (the
// rollback layout the updater pins). Artifact URLs are rewritten from relative
// file names to the release download URLs, so the site only holds small YAML.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = 'kanitmann01/nexuus-bot'
const CHANNEL_FILES = ['alpha.yml', 'alpha-mac.yml', 'alpha-linux.yml']
const PREVIOUS_RELEASES = 2
// The feed lives at the /updates/ path of the project Pages site, so the
// uploaded artifact (site/) must contain that directory.
const SITE_DIR = 'site'
const FEED_DIR = join(SITE_DIR, 'updates')

const require = createRequire(import.meta.resolve('electron-updater'))
const { load } = require('js-yaml')

export const releaseDownloadBase = (tag) =>
  `https://github.com/${REPO}/releases/download/${tag}`

/**
 * Points every relative `- url:` entry at the release asset and returns the
 * rewritten metadata. Absolute URLs are kept. Throws when there is nothing to
 * rewrite, because a channel file without artifacts is a broken feed.
 */
export const rewriteChannelMetadata = (source, tag) => {
  let entries = 0
  const lines = source.split(/\r?\n/).map((line) => {
    const match = /^(\s*-\s*url:\s*)(\S+)(\s*)$/.exec(line)
    if (!match) return line
    entries += 1
    const [, prefix, url, suffix] = match
    if (url.includes('://')) return line
    return `${prefix}${releaseDownloadBase(tag)}/${url}${suffix}`
  })
  if (entries === 0) throw new Error(`No "- url:" entries in the channel metadata for ${tag}`)
  return lines.join('\n')
}

/** The version a channel file describes, used as its rollback directory name. */
export const channelVersion = (source, tag) => {
  const version = load(source)?.version
  if (typeof version !== 'string' || !version) {
    throw new Error(`No version in the channel metadata for ${tag}`)
  }
  return version
}

const run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const previousTags = (tag) => {
  const releases = JSON.parse(
    run('gh', ['release', 'list', '--repo', REPO, '--limit', '30', '--json', 'tagName,isPrerelease']),
  )
  // gh lists newest first; "previous" means older than the tag being deployed.
  const prereleases = releases
    .filter((release) => release.isPrerelease)
    .map((release) => release.tagName)
  const index = prereleases.indexOf(tag)
  const older = index >= 0 ? prereleases.slice(index + 1) : prereleases.filter((name) => name !== tag)
  return older.slice(0, PREVIOUS_RELEASES)
}

const download = (tag, name, directory) => {
  mkdirSync(directory, { recursive: true })
  const target = join(directory, name)
  try {
    run('gh', ['release', 'download', tag, '--repo', REPO, '--pattern', name, '--dir', directory, '--clobber'])
  } catch (error) {
    throw new Error(
      `Release ${tag} has no ${name} asset (${error.stderr?.trim() || error.message}). ` +
        'Releases published before the update metadata fix have none; deploy a feed from a release that has them.',
    )
  }
  return readFileSync(target, 'utf8')
}

async function main() {
  const tag = process.argv[2] ?? `v${JSON.parse(readFileSync('package.json', 'utf8')).version}`
  const baseUrl = load(readFileSync('electron-builder.yml', 'utf8'))?.publish?.url
  if (typeof baseUrl !== 'string' || !baseUrl.endsWith('/')) {
    throw new Error('electron-builder.yml needs an absolute publish.url ending in /')
  }
  const tags = [tag, ...previousTags(tag)]
  console.log(`Feed base URL: ${baseUrl}`)
  console.log(`Deploying the feed for ${tags.join(', ')}`)

  // A whole-directory deploy replaces the site, so stale files must not survive.
  rmSync(SITE_DIR, { recursive: true, force: true })
  const work = mkdtempSync(join(tmpdir(), 'nexuus-update-feed-'))
  try {
    for (const releaseTag of tags) {
      const files = []
      let missing = null
      for (const name of CHANNEL_FILES) {
        try {
          files.push({ name, source: download(releaseTag, name, join(work, releaseTag)) })
        } catch (error) {
          missing = error
          break
        }
      }
      if (missing) {
        // The current release must be complete; an older prerelease published
        // before the metadata fix simply has no rollback entry.
        if (releaseTag === tag) throw missing
        console.warn(`Skipping ${releaseTag}: ${missing.message}`)
        continue
      }
      const versions = new Set(files.map(({ source }) => channelVersion(source, releaseTag)))
      if (versions.size !== 1) {
        throw new Error(`Channel files for ${releaseTag} disagree on the version`)
      }
      const [version] = versions
      mkdirSync(join(FEED_DIR, version), { recursive: true })
      for (const { name, source } of files) {
        const rewritten = rewriteChannelMetadata(source, releaseTag)
        writeFileSync(join(FEED_DIR, version, name), rewritten)
        if (releaseTag === tag) writeFileSync(join(FEED_DIR, name), rewritten)
      }
      console.log(`Wrote ${releaseTag} (${version})`)
    }
    console.log(`Feed written to ${FEED_DIR}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
