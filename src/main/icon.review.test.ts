// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

// Independent review tests for #106 slice A (verifier). Written from the spec, not the implementation.
const root = resolve(dirname(new URL(import.meta.url).pathname), '../..')
const read = (p: string): Buffer => readFileSync(join(root, p))
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface Png {
  w: number
  h: number
  depth: number
  colorType: number
}
const parsePng = (b: Buffer): Png => {
  expect(b.subarray(0, 8).equals(SIG)).toBe(true)
  let o = 8
  let ihdr: Buffer | undefined
  const idat: Buffer[] = []
  let ended = false
  while (o < b.length) {
    const len = b.readUInt32BE(o)
    const type = b.subarray(o + 4, o + 8).toString('ascii')
    const data = b.subarray(o + 8, o + 8 + len)
    if (type === 'IHDR') ihdr = data
    if (type === 'IDAT') idat.push(data)
    if (type === 'IEND') ended = true
    o += 12 + len
  }
  expect(ended).toBe(true)
  expect(o).toBe(b.length)
  if (!ihdr) throw new Error('no IHDR')
  const w = ihdr.readUInt32BE(0)
  const h = ihdr.readUInt32BE(4)
  const depth = ihdr[8] ?? 0
  const colorType = ihdr[9] ?? 0
  // RGBA8: each scanline is 1 filter byte + 4*w bytes
  expect(colorType).toBe(6)
  expect(depth).toBe(8)
  expect(inflateSync(Buffer.concat(idat)).length).toBe(h * (1 + 4 * w))
  return { w, h, depth, colorType }
}

describe('review: binary artifacts parse', () => {
  it('icon.png is a well-formed 512x512 RGBA8 PNG', () => {
    const p = parsePng(read('build/icon.png'))
    expect([p.w, p.h]).toEqual([512, 512])
  })

  it('icon.ico lists 16..256 entries, each a well-formed PNG of the declared size', () => {
    const b = read('build/icon.ico')
    expect([b.readUInt16LE(0), b.readUInt16LE(2)]).toEqual([0, 1])
    const n = b.readUInt16LE(4)
    const sizes: number[] = []
    for (let i = 0; i < n; i++) {
      const e = 6 + i * 16
      const w = b[e] || 256
      const h = b[e + 1] || 256
      const len = b.readUInt32LE(e + 8)
      const off = b.readUInt32LE(e + 12)
      expect(off + len).toBeLessThanOrEqual(b.length)
      const png = parsePng(b.subarray(off, off + len))
      expect([png.w, png.h]).toEqual([w, h])
      sizes.push(w)
    }
    expect(Math.max(...sizes)).toBe(256)
    expect(sizes).toEqual(expect.arrayContaining([16, 32, 48, 64, 128, 256]))
  })

  it('icon.icns has a self-consistent element table with every size 16..512', () => {
    const b = read('build/icon.icns')
    expect(b.subarray(0, 4).toString('ascii')).toBe('icns')
    expect(b.readUInt32BE(4)).toBe(b.length)
    const px = new Set<number>()
    let o = 8
    while (o < b.length) {
      const len = b.readUInt32BE(o + 4)
      expect(len).toBeGreaterThanOrEqual(8)
      const data = b.subarray(o + 8, o + len)
      if (data.subarray(0, 8).equals(SIG)) px.add(parsePng(data).w)
      else
        px.add(
          ({ ic04: 16, ic05: 32 } as Record<string, number>)[
            b.subarray(o, o + 4).toString('ascii')
          ] ?? 0,
        )
      o += len
    }
    expect(o).toBe(b.length)
    for (const s of [16, 32, 64, 128, 256, 512]) expect(px.has(s)).toBe(true)
  })
})

describe('review: packaging config guards', () => {
  const yaml = (() => {
    const req = createRequire(createRequire(join(root, 'package.json')).resolve('electron-updater'))
    const y = req('js-yaml') as { load(s: string): Record<string, unknown> }
    return y.load(read('electron-builder.yml').toString('utf8'))
  })()

  it('files: is exactly the pre-slice list (no build/** shipped into the asar)', () => {
    expect(yaml.files).toEqual([
      'out/**',
      'node_modules/better-sqlite3/**',
      'node_modules/csv-parse/**',
      '!node_modules/argparse/**',
      '!node_modules/js-yaml/bin/**',
    ])
  })

  it('extraResources is exactly app-update.yml and icon.png', () => {
    expect(yaml.extraResources).toEqual([
      { from: 'build/app-update.yml', to: 'app-update.yml' },
      { from: 'build/icon.png', to: 'icon.png' },
    ])
  })

  it('each platform icon is a committed file with the matching extension', () => {
    for (const [key, ext] of [
      ['mac', 'icns'],
      ['win', 'ico'],
      ['linux', 'png'],
    ] as const) {
      const icon = (yaml[key] as { icon: string }).icon
      expect(icon).toBe(`build/icon.${ext}`)
      expect(existsSync(join(root, icon))).toBe(true)
    }
    expect((yaml.directories as { buildResources: string }).buildResources).toBe('build')
  })

  it('the generator is wired into no package script, workflow or builder config', () => {
    for (const f of [
      'package.json',
      'electron-builder.yml',
      '.github/workflows/ci.yml',
      '.github/workflows/package.yml',
    ]) {
      expect(read(f).toString('utf8')).not.toContain('generate-icons')
    }
  })
})

describe('review: window icon and favicon wiring', () => {
  const main = read('src/main/index.ts').toString('utf8')

  it('passes the icon only on linux/win32, packaged from resourcesPath, dev guarded by existsSync', () => {
    expect(main).toMatch(/app\.isPackaged\s*\?\s*join\(process\.resourcesPath,\s*'icon\.png'\)/)
    expect(main).toMatch(/process\.platform === 'linux' \|\| process\.platform === 'win32'/)
    expect(main).toMatch(/existsSync\(iconPath\)/)
    expect(main).not.toMatch(/darwin[^\n]*icon/)
  })

  it('dev path resolves from the compiled out/main directory to build/icon.png', () => {
    expect(main).toContain("join(__dirname, '../../build/icon.png')")
    expect(existsSync(resolve(root, 'out/main', '../../build/icon.png'))).toBe(true)
  })

  it('index.html links /icon.svg and the svg is in the Vite public dir', () => {
    expect(read('src/renderer/index.html').toString('utf8')).toContain(
      '<link rel="icon" type="image/svg+xml" href="/icon.svg" />',
    )
    expect(existsSync(join(root, 'src/renderer/public/icon.svg'))).toBe(true)
  })
})
