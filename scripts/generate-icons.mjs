// Run manually on any OS: node scripts/generate-icons.mjs
// This is not a build step. Outputs are committed so electron-builder does not
// download its icons toolset, which contains MPL/LGPL components (D31).
//
// The source SVG is rendered once by Playwright's Chromium (Apache-2.0, already
// approved) and resized in the same browser. The ICO and ICNS containers are
// written in plain JS, so the script needs no macOS `sips`/`iconutil` (D99).
// Chromium rasterises deterministically for a given version, but a Playwright
// upgrade can shift a few pixels, so review the regenerated binaries together.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function assertPng(png, size) {
  if (
    !png.subarray(0, 8).equals(pngSignature) ||
    png.subarray(12, 16).toString('ascii') !== 'IHDR' ||
    png.readUInt32BE(16) !== size ||
    png.readUInt32BE(20) !== size
  ) {
    throw new Error(`Invalid ${size}x${size} PNG`)
  }
  return png
}

const svg = readFileSync(join(root, 'src/renderer/public/icon.svg'), 'utf8')
const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 1024 },
    deviceScaleFactor: 1,
  })
  await page.goto(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
  const source = await page.screenshot({ omitBackground: true })

  const resized = new Map()
  const resize = async (size) => {
    const cached = resized.get(size)
    if (cached) return cached
    const dataUrl = await page.evaluate(
      async ({ source, size }) => {
        const image = new Image()
        image.src = `data:image/png;base64,${source}`
        await image.decode()
        const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas')
        canvas.width = size
        canvas.height = size
        const context = canvas.getContext('2d')
        context.imageSmoothingQuality = 'high'
        context.drawImage(image, 0, 0, size, size)
        return canvas.toDataURL('image/png')
      },
      { source: source.toString('base64'), size },
    )
    const png = assertPng(Buffer.from(dataUrl.split(',')[1], 'base64'), size)
    resized.set(size, png)
    return png
  }
  writeFileSync(join(root, 'build/icon.png'), await resize(512))

  const sizes = [16, 32, 48, 64, 128, 256]
  const images = []
  for (const size of sizes) images.push(await resize(size))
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

  // PNG-bearing ICNS entries: 16, 32, 64, 128, 256, 512 and 512@2x (1024).
  const icnsTypes = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
  ]
  const entries = []
  for (const [type, size] of icnsTypes) {
    const image = await resize(size)
    const entry = Buffer.alloc(8)
    entry.write(type, 0, 'ascii')
    entry.writeUInt32BE(image.length + 8, 4)
    entries.push(entry, image)
  }
  const body = Buffer.concat(entries)
  const icns = Buffer.alloc(8)
  icns.write('icns', 0, 'ascii')
  icns.writeUInt32BE(body.length + 8, 4)
  writeFileSync(join(root, 'build/icon.icns'), Buffer.concat([icns, body]))
} finally {
  await browser.close()
}
