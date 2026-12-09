import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const repo = 'kanitmann01/nexuus-bot'
const legacyRepo = 'kanitmann01/agent-desk'
const tag = `v${JSON.parse(readFileSync('package.json', 'utf8')).version}`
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

checkLatest(repo)
checkLatest(legacyRepo, 'v0.1.2')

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
  console.log(`${repo} ${release.tagName}: prerelease=${release.isPrerelease}, draft=${release.isDraft}`)
  if (release.tagName !== tag || release.isPrerelease !== true || release.isDraft !== false)
    fail(`${tag} must be a published prerelease`)
  const names = release.assets.map((asset) => asset.name)
  console.log(`Published assets: ${names.join(', ') || '(none)'}`)
  for (const metadata of ['alpha.yml', 'alpha-mac.yml', 'alpha-linux.yml']) {
    if (!names.includes(metadata)) fail(`Missing alpha channel metadata: ${metadata}`)
  }
  for (const extension of ['.exe', '.zip']) {
    const installers = names.filter((name) => name.endsWith(extension))
    if (!installers.length) fail(`No ${extension} update artifact found`)
    for (const installer of installers) {
      if (!names.includes(`${installer}.blockmap`)) fail(`Missing blockmap: ${installer}.blockmap`)
    }
  }
  console.log('Asset names alone do not verify metadata contents or a configured generic feed.')
} catch (error) {
  fail(`${repo} ${tag} could not be checked: ${error.message}`)
}

if (failed) process.exitCode = 1
