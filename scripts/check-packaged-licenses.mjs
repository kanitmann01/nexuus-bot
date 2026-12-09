import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { listPackage } from '@electron/asar'

const archive = process.argv[2]
if (!archive || process.argv.length !== 3 || !existsSync(archive)) {
  throw new Error('Usage: check-packaged-licenses.mjs <path-to-app.asar>')
}
const banned = /lightningcss|caniuse-lite|argparse/i
function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return [path, ...(entry.isDirectory() ? walk(path) : [])]
  })
}
const unpacked = `${archive}.unpacked`
const matches = [
  ...listPackage(archive),
  ...walk(unpacked).map((path) => relative(unpacked, path)),
].filter((path) => banned.test(path))
if (matches.length) {
  console.error(`Build-only dependencies found in packaged app:\n${matches.join('\n')}`)
  process.exitCode = 1
} else console.log('No lightningcss, caniuse-lite or argparse paths found in app.asar or app.asar.unpacked')
