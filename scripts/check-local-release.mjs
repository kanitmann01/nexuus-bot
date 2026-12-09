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
  windows: { suffix: '', artifacts: ['.exe'], blockmaps: ['.exe'] },
  macos: { suffix: '-mac', artifacts: ['.zip', '.dmg'], blockmaps: ['.zip', '.dmg'] },
  linux: { suffix: '-linux', artifacts: ['.AppImage'], blockmaps: [] },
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
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
