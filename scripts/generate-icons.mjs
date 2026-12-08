// Run manually on macOS: node scripts/generate-icons.mjs
// This is not a build step. Outputs are committed so electron-builder does not
// download its icons toolset, which contains MPL/LGPL components (D31).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

if (process.platform !== 'darwin') throw new Error('Icon generation requires macOS')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(join(tmpdir(), 'nexuus-icons-'))
const iconset = join(temp, 'icon.iconset')
const source = join(temp, 'source.png')
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function resize(size, destination) {
  execFileSync('sips', ['-z', String(size), String(size), source, '--out', destination], {
    stdio: 'ignore',
  })
  const png = readFileSync(destination)
  if (
    !png.subarray(0, 8).equals(pngSignature) ||
    png.subarray(12, 16).toString('ascii') !== 'IHDR' ||
    png.readUInt32BE(16) !== size ||
    png.readUInt32BE(20) !== size
  ) {
    throw new Error(`Invalid ${size}x${size} PNG: ${destination}`)
  }
  return png
}

try {
  const svg = readFileSync(join(root, 'src/renderer/public/icon.svg'), 'utf8')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 1024 },
      deviceScaleFactor: 1,
    })
    await page.goto(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
    await page.screenshot({ path: source, omitBackground: true })
  } finally {
    await browser.close()
  }

  resize(512, join(root, 'build/icon.png'))

  const sizes = [16, 32, 48, 64, 128, 256]
  const images = sizes.map((size) => resize(size, join(temp, `ico-${size}.png`)))
  const header = Buffer.alloc(6 + sizes.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  for (const [index, size] of sizes.entries()) {
    const image = images[index]
    const entry = 6 + index * 16
    header[entry] = size === 256 ? 0 : size
    header[entry + 1] = size === 256 ? 0 : size
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(image.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += image.length
  }
  writeFileSync(join(root, 'build/icon.ico'), Buffer.concat([header, ...images]))

  execFileSync('mkdir', [iconset])
  for (const size of [16, 32, 128, 256, 512]) {
    resize(size, join(iconset, `icon_${size}x${size}.png`))
    resize(size * 2, join(iconset, `icon_${size}x${size}@2x.png`))
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(root, 'build/icon.icns')])
} finally {
  rmSync(temp, { recursive: true, force: true })
}
