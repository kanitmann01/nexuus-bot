import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'

// Use the same YAML parser as electron-updater without adding a dependency.
const require = createRequire(import.meta.resolve('electron-updater'))
const { load } = require('js-yaml')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const platform = process.argv[2]
const platforms = {
  windows: { suffix: '', artifacts: ['.exe'], blockmaps: ['.exe'], macos: false },
  macos: { suffix: '-mac', artifacts: ['.zip', '.dmg'], blockmaps: ['.zip', '.dmg'], macos: true },
  linux: { suffix: '-linux', artifacts: ['.AppImage'], blockmaps: [], macos: false },
}

// The app-update.yml inside the built app: installer targets overwrite the
// manual --dir copy with one generated from the publish config (on Linux every
// target, --dir included, gets the generated file), and the app reads this file
// for its feed when no environment override is set.
function appUpdatePath(macos) {
  const entries = readdirSync('dist')
  if (macos) {
    const bundle = entries.find((name) => name.startsWith('mac'))
    if (!bundle) throw new Error('Missing macOS build in dist')
    const app = readdirSync(join('dist', bundle)).find((name) => name.endsWith('.app'))
    if (!app) throw new Error(`Missing app bundle in dist/${bundle}`)
    return join('dist', bundle, app, 'Contents', 'Resources', 'app-update.yml')
  }
  const unpacked = entries.find((name) => name.endsWith('-unpacked'))
  if (!unpacked) throw new Error('Missing unpacked build in dist')
  return join('dist', unpacked, 'resources', 'app-update.yml')
}

function checkAppUpdate(configuredUrl, macos) {
  const path = appUpdatePath(macos)
  const info = load(readFileSync(path, 'utf8'))
  if (info?.provider !== 'generic') throw new Error(`${path} must declare provider: generic`)
  if (info?.url !== configuredUrl) {
    throw new Error(`${path} url ${info?.url} does not match the configured ${configuredUrl}`)
  }
  console.log(`Verified ${path} points at ${configuredUrl}`)
}

async function main() {
  const config = platforms[platform]
  if (!config) throw new Error('Usage: node scripts/check-local-release.mjs windows|macos|linux')
  const channel = version.split('+')[0].split('-')[1]?.split('.')[0] ?? 'latest'
  const metadata = `${channel}${config.suffix}.yml`
  if (platform === 'linux' && !readdirSync('dist').some((name) => name.endsWith('.deb'))) {
    throw new Error('Missing .deb installer')
  }
  const info = load(readFileSync(join('dist', metadata), 'utf8'))
  if (info?.version !== version || !Array.isArray(info.files) || info.files.length === 0) {
    throw new Error(`Invalid version or files in ${metadata}`)
  }
  for (const extension of config.artifacts) {
    if (!info.files.some((file) => file.url?.endsWith(extension))) {
      throw new Error(`${metadata} is missing a ${extension} artifact`)
    }
  }
  for (const file of info.files) {
    if (typeof file.url !== 'string' || basename(file.url) !== file.url || !file.sha512) {
      throw new Error(`Invalid artifact entry in ${metadata}`)
    }
    const path = join('dist', file.url)
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    if (hash.digest('base64') !== file.sha512) throw new Error(`SHA-512 mismatch: ${file.url}`)
    if (file.size != null && statSync(path).size !== file.size) {
      throw new Error(`Size mismatch: ${file.url}`)
    }
    if (config.blockmaps.some((extension) => file.url.endsWith(extension))) {
      if (!statSync(`${path}.blockmap`).size) throw new Error(`Empty blockmap: ${file.url}`)
    }
    if (platform === 'linux' && file.url.endsWith('.AppImage') && !(file.blockMapSize > 0)) {
      throw new Error(`Missing embedded blockmap size: ${file.url}`)
    }
    console.log(`Verified ${file.url}`)
  }
  console.log(`Verified ${metadata}`)
  const configuredUrl = load(readFileSync('electron-builder.yml', 'utf8'))?.publish?.url
  if (typeof configuredUrl !== 'string' || !configuredUrl.startsWith('https://')) {
    throw new Error('electron-builder.yml needs an absolute HTTPS publish.url')
  }
  checkAppUpdate(configuredUrl, config.macos)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
