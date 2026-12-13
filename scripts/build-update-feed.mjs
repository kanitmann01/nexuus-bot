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
const SITE_DIR = 'site'

const require = createRequire(import.meta.resolve('electron-updater'))
const { load } = require('js-yaml')

export const releaseDownloadBase = (tag) =>
  `https://github.com/${REPO}/releases/download/${tag}`

/**
 * Applies visit to the lines of the top-level files: mapping only, so a bullet
 * in a releaseNotes block is never mistaken for an artifact entry. Formatting of
 * every line is preserved.
 */
const inFilesSection = (source, visit) => {
  let inFiles = false
  return source.split(/\r?\n/).map((line) => {
    if (/^files:\s*$/.test(line)) inFiles = true
    // The next top-level key ends the section; a column-0 comment does not.
    else if (inFiles && /^\S/.test(line) && !line.startsWith('#')) inFiles = false
    return inFiles ? visit(line) : line
  })
}

/**
 * Points every relative `- url:` entry of the files section at the release
 * asset and returns the rewritten metadata. Absolute URLs are kept. Throws when
 * there is nothing to rewrite, because a channel file without artifacts is a
 * broken feed.
 */
export const rewriteChannelMetadata = (source, tag) => {
  let entries = 0
  const lines = inFilesSection(source, (line) => {
    // The name is captured whole, spaces included: a name that does not exist
    // as an asset must reach the asset check and fail there, not be mangled.
    const match = /^(\s*-\s*url:\s*)(.+?)(\s*)$/.exec(line)
    if (!match) return line
    entries += 1
    const [, prefix, url, suffix] = match
    if (url.includes('://')) return line
    return `${prefix}${releaseDownloadBase(tag)}/${url}${suffix}`
  })
  if (entries === 0) throw new Error(`No "- url:" entries in the channel metadata for ${tag}`)
  return lines.join('\n')
}

/** The artifact file names the files section references, in order. */
export const artifactNames = (source) => {
  const names = []
  inFilesSection(source, (line) => {
    const match = /^\s*-\s*url:\s*(.+?)\s*$/.exec(line)
    if (match?.[1]) names.push(match[1].slice(match[1].lastIndexOf('/') + 1))
    return line
  })
  return names
}

/**
 * Fails when a channel file names an artifact the release does not publish.
 * No name mangling is guessed: the real asset list is the authority.
 */
export const assertPublishedArtifacts = (source, assetNames, label) => {
  const missing = artifactNames(source).filter((name) => !assetNames.includes(name))
  if (missing.length) {
    throw new Error(`${label} references ${missing.join(', ')}, which the release does not publish`)
  }
}

/**
 * The directory inside the Pages artifact that serves the base URL. The artifact
 * is served at https://<owner>.github.io/<repo>/, so the URL path below that root
 * is the feed path. A different host, port or path fails loudly instead of
 * deploying the feed somewhere the app never looks.
 */
export const feedDirectory = (baseUrl, siteDir = SITE_DIR) => {
  const url = new URL(baseUrl)
  const siteRoot = `/${REPO.split('/')[1]}/`
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.hostname !== 'kanitmann01.github.io' ||
    !url.pathname.startsWith(siteRoot)
  ) {
    throw new Error(
      `publish.url ${baseUrl} is not under https://kanitmann01.github.io${siteRoot}; update feedDirectory for the new Pages layout`,
    )
  }
  const segments = url.pathname.slice(siteRoot.length).split('/').filter(Boolean)
  if (segments.length === 0) {
    throw new Error(`publish.url ${baseUrl} is the Pages site root; the feed needs its own path`)
  }
  return join(siteDir, ...segments)
}

/** The version a channel file describes, used as its rollback directory name. */
export const channelVersion = (source, tag) => {
  const version = load(source)?.version
  if (typeof version !== 'string' || !version) {
    throw new Error(`No version in the channel metadata for ${tag}`)
  }
  return version
}

/**
 * Writes one release's channel files below feedDir (and at its root for the
 * current release). A failure for an older release is a warning, because a
 * rollback entry is optional; the current release must succeed.
 */
export const deployRelease = (
  releaseTag,
  { current, feedDir, workDir, downloadChannel, listAssets, warn = console.warn },
) => {
  try {
    const files = CHANNEL_FILES.map((name) => ({
      name,
      source: downloadChannel(releaseTag, name, join(workDir, releaseTag)),
    }))
    const versions = new Set(files.map(({ source }) => channelVersion(source, releaseTag)))
    if (versions.size !== 1) {
      throw new Error(`Channel files for ${releaseTag} disagree on the version`)
    }
    const assets = listAssets(releaseTag)
    const rewritten = files.map(({ name, source }) => {
      const metadata = rewriteChannelMetadata(source, releaseTag)
      assertPublishedArtifacts(metadata, assets, `${name} for ${releaseTag}`)
      return { name, metadata }
    })
    const [version] = versions
    mkdirSync(join(feedDir, version), { recursive: true })
    for (const { name, metadata } of rewritten) {
      writeFileSync(join(feedDir, version, name), metadata)
      if (current) writeFileSync(join(feedDir, name), metadata)
    }
    console.log(`Wrote ${releaseTag} (${version})`)
    return true
  } catch (error) {
    if (current) throw error
    warn(`Skipping ${releaseTag}: ${error.message}`)
    return false
  }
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

const releaseAssets = (tag) =>
  JSON.parse(run('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'assets'])).assets.map(
    (asset) => asset.name,
  )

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
  const feedDir = feedDirectory(baseUrl)
  const tags = [tag, ...previousTags(tag)]
  console.log(`Feed base URL: ${baseUrl} (site directory ${feedDir})`)
  console.log(`Deploying the feed for ${tags.join(', ')}`)

  // A whole-directory deploy replaces the site, so stale files must not survive.
  rmSync(SITE_DIR, { recursive: true, force: true })
  const work = mkdtempSync(join(tmpdir(), 'nexuus-update-feed-'))
  try {
    for (const releaseTag of tags) {
      deployRelease(releaseTag, {
        current: releaseTag === tag,
        feedDir,
        workDir: work,
        downloadChannel: download,
        listAssets: releaseAssets,
      })
    }
    console.log(`Feed written to ${feedDir}`)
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
