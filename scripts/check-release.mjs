import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.resolve('electron-updater'))
const { load } = require('js-yaml')

const repo = 'kanitmann01/nexuus-bot'
const legacyRepo = 'kanitmann01/agent-desk'
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const tag = `v${version}`
const releaseDownloadBase = `https://github.com/${repo}/releases/download/${tag}`
const channelFiles = ['alpha.yml', 'alpha-mac.yml', 'alpha-linux.yml']
let failed = false

function fail(message) {
  console.error(`FAIL: ${message}`)
  failed = true
}

function gh(args, allow404 = false) {
  const result = spawnSync('gh', args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    if (allow404 && /\(HTTP 404\)/.test(result.stderr)) return null
    throw new Error(`gh ${args.join(' ')} failed: ${result.stderr.trim()}`)
  }
  return JSON.parse(result.stdout)
}

function checkLatest(repository, expectedTag) {
  try {
    // Verify access to the repository before interpreting a latest 404 as no release.
    gh(['api', `repos/${repository}`])
    const latest = gh(['api', `repos/${repository}/releases/latest`], true)
    if (!latest) {
      console.log(`${repository} latest: none (HTTP 404)`)
      if (expectedTag) fail(`${repository} latest must be ${expectedTag}`)
      return
    }
    console.log(`${repository} latest: ${latest.tag_name} (prerelease: ${latest.prerelease})`)
    if (latest.prerelease !== false || latest.draft !== false)
      fail(`${repository} latest must be a published stable release`)
    if (expectedTag && latest.tag_name !== expectedTag)
      fail(`${repository} latest must be ${expectedTag}`)
    if (repository === repo && latest.tag_name === tag) fail(`${tag} must not be latest`)
  } catch (error) {
    fail(`${repository} latest could not be checked: ${error.message}`)
  }
}

/** Resolves a feed path against the base URL, keeping a missing trailing slash from eating a segment. */
export function feedUrl(base, path = '') {
  return new URL(path, base.endsWith('/') ? base : `${base}/`).toString()
}

/**
 * Problems in one deployed channel file: the version must match this release,
 * every artifact URL must be an absolute release download URL, and every named
 * artifact must exist with the published size (names and sizes only, no
 * downloads). Returns an empty list for a valid file.
 */
export function channelProblems(source, { assets, expectedVersion, downloadBase }) {
  const problems = []
  let info
  try {
    info = load(source)
  } catch (error) {
    return [`channel file is not valid YAML: ${error.message}`]
  }
  if (info?.version !== expectedVersion)
    problems.push(`version must be ${expectedVersion}, got ${info?.version}`)
  if (!Array.isArray(info?.files) || info.files.length === 0) {
    problems.push('no artifact entries')
    return problems
  }
  for (const file of info.files) {
    const url = file?.url
    if (typeof url !== 'string' || !url.startsWith(`${downloadBase}/`)) {
      problems.push(`artifact URL is not under ${downloadBase}/: ${url}`)
      continue
    }
    const name = url.slice(downloadBase.length + 1)
    if (!name || name.includes('/')) {
      problems.push(`artifact URL does not name one release asset: ${url}`)
      continue
    }
    const asset = assets.find((entry) => entry.name === name)
    if (!asset) {
      problems.push(`artifact ${name} is not a release asset`)
    } else if (typeof file.size !== 'number') {
      problems.push(`artifact ${name} has no size to compare with the release asset`)
    } else if (file.size !== asset.size) {
      problems.push(`artifact ${name} size ${file.size} does not match the release asset ${asset.size}`)
    }
  }
  return problems
}

async function fetchText(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

/**
 * Problems with the deployed feed: every channel file and the versioned
 * rollback copy must be reachable and valid against the release assets.
 * `fetchContent` is injectable so the network stays out of the tests.
 */
export async function deployedFeedProblems(base, assets, fetchContent = fetchText) {
  const problems = []
  const read = async (path) => {
    try {
      return await fetchContent(feedUrl(base, path))
    } catch (error) {
      problems.push(`${path} could not be fetched: ${error.message}`)
      return null
    }
  }
  for (const path of [...channelFiles, `${version}/alpha.yml`]) {
    const source = await read(path)
    if (source === null) continue
    const found = channelProblems(source, {
      assets,
      expectedVersion: version,
      downloadBase: releaseDownloadBase,
    })
    for (const problem of found) problems.push(`${path}: ${problem}`)
  }
  return problems
}

async function checkDeployedFeed(assets) {
  const base = load(readFileSync('electron-builder.yml', 'utf8'))?.publish?.url
  if (typeof base !== 'string' || !base.startsWith('https://')) {
    return fail('electron-builder.yml needs an absolute HTTPS publish.url')
  }
  console.log(`Deployed feed: ${base}`)
  for (const problem of await deployedFeedProblems(base, assets)) fail(problem)
}

async function main() {
  checkLatest(repo)
  checkLatest(legacyRepo, 'v0.1.2')

  let assets = null
  try {
    const release = gh([
      'release',
      'view',
      tag,
      '--repo',
      repo,
      '--json',
      'tagName,isPrerelease,isDraft,assets',
    ])
    console.log(
      `${repo} ${release.tagName}: prerelease=${release.isPrerelease}, draft=${release.isDraft}`,
    )
    if (release.tagName !== tag || release.isPrerelease !== true || release.isDraft !== false)
      fail(`${tag} must be a published prerelease`)
    const names = release.assets.map((asset) => asset.name)
    assets = release.assets
    console.log(`Published assets: ${names.join(', ') || '(none)'}`)
    for (const metadata of channelFiles) {
      if (!names.includes(metadata)) fail(`Missing alpha channel metadata: ${metadata}`)
    }
    for (const extension of ['.exe', '.zip']) {
      const installers = names.filter((name) => name.endsWith(extension))
      if (!installers.length) fail(`No ${extension} update artifact found`)
      for (const installer of installers) {
        if (!names.includes(`${installer}.blockmap`)) fail(`Missing blockmap: ${installer}.blockmap`)
      }
    }
  } catch (error) {
    fail(`${repo} ${tag} could not be checked: ${error.message}`)
  }
  if (assets) await checkDeployedFeed(assets)

  if (failed) process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
