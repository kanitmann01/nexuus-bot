// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Slice A of #106: the app icon. One SVG source plus three committed binaries,
// so electron-builder never runs its (non-MIT) icons toolset (D31).

const SVG_PATH = resolve('src/renderer/public/icon.svg')
const PNG_PATH = resolve('build/icon.png')
const ICO_PATH = resolve('build/icon.ico')
const ICNS_PATH = resolve('build/icon.icns')
const BUILDER_CONFIG_PATH = resolve('electron-builder.yml')

const readSvg = (): string => readFileSync(SVG_PATH, 'utf8')

interface XmlElement {
  readonly localName: string
  readonly namespaceURI: string | null
  getAttribute(name: string): string | null
}

interface XmlDocument {
  readonly documentElement: XmlElement
  getElementsByTagName(name: string): ArrayLike<XmlElement>
}

// jsdom is a dev dependency without bundled types, and the node tsconfig has no
// DOM lib, so describe the sliver of it this test uses.
const requireFromRoot = createRequire(resolve('package.json'))
const { JSDOM } = requireFromRoot('jsdom') as {
  JSDOM: new (
    source: string,
    options: { contentType: string },
  ) => { window: { document: XmlDocument } }
}

const parseSvg = (): XmlDocument => {
  // A strict XML parse: malformed markup throws, and a <parsererror> element is
  // what a browser-style parser would report instead.
  const { document } = new JSDOM(readSvg(), { contentType: 'image/svg+xml' }).window
  expect(document.getElementsByTagName('parsererror')).toHaveLength(0)
  return document
}

describe('icon source SVG (A1)', () => {
  it('is well-formed XML with a 1024 square viewBox', () => {
    const root = parseSvg().documentElement
    expect(root.localName).toBe('svg')
    expect(root.namespaceURI).toBe('http://www.w3.org/2000/svg')
    expect(root.getAttribute('viewBox')).toBe('0 0 1024 1024')
  })

  it('draws the face over a full-canvas dark background', () => {
    const rects = Array.from(parseSvg().getElementsByTagName('rect')).map((rect) => ({
      fill: rect.getAttribute('fill')?.toUpperCase(),
      x: rect.getAttribute('x'),
      y: rect.getAttribute('y'),
      width: rect.getAttribute('width'),
      height: rect.getAttribute('height'),
      rx: rect.getAttribute('rx'),
    }))

    expect(rects).toEqual([
      { fill: '#060609', x: '0', y: '0', width: '1024', height: '1024', rx: null },
      { fill: '#FBFBFB', x: '112', y: '112', width: '800', height: '800', rx: '275' },
      { fill: '#060609', x: '275', y: '437', width: '175', height: '150', rx: '50' },
      { fill: '#060609', x: '575', y: '437', width: '175', height: '150', rx: '50' },
    ])
  })

  it('hard-codes the colours: no <style>, @media or prefers-color-scheme', () => {
    const text = readSvg()
    expect(parseSvg().getElementsByTagName('style')).toHaveLength(0)
    expect(text).not.toMatch(/<style/i)
    expect(text).not.toContain('@media')
    expect(text).not.toContain('prefers-color-scheme')
  })
})

const pngDimensions = (bytes: Buffer): { width: number; height: number } => {
  expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe('committed icon binaries (A2)', () => {
  it('commits build/icon.png, build/icon.ico and build/icon.icns', () => {
    expect({
      png: existsSync(PNG_PATH),
      ico: existsSync(ICO_PATH),
      icns: existsSync(ICNS_PATH),
    }).toEqual({ png: true, ico: true, icns: true })
  })

  it('build/icon.png is a real 512x512 PNG', () => {
    const bytes = readFileSync(PNG_PATH)
    // PNG signature, then the IHDR chunk: length(4) "IHDR"(4) width(4, BE) height(4, BE).
    expect(bytes.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
    expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR')
    expect({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }).toEqual({
      width: 512,
      height: 512,
    })
  })

  it('build/icon.ico reports a largest image of at least 256 (electron-builder rejects less)', () => {
    const bytes = readFileSync(ICO_PATH)
    // ICONDIR: reserved(2)=0, type(2)=1 (icon), count(2); then 16-byte ICONDIRENTRYs
    // whose first two bytes are width and height, where 0 means 256.
    expect(bytes.readUInt16LE(0)).toBe(0)
    expect(bytes.readUInt16LE(2)).toBe(1)
    const count = bytes.readUInt16LE(4)
    expect(count).toBeGreaterThan(0)
    expect(bytes.length).toBeGreaterThanOrEqual(6 + count * 16)

    let max = 0
    for (let index = 0; index < count; index += 1) {
      const entry = 6 + index * 16
      const declared = { width: bytes[entry] || 256, height: bytes[entry + 1] || 256 }
      max = Math.max(max, declared.width)
      const offset = bytes.readUInt32LE(entry + 12)
      const image = bytes.subarray(offset, offset + bytes.readUInt32LE(entry + 8))
      expect(pngDimensions(image)).toEqual(declared)
    }
    expect(max).toBeGreaterThanOrEqual(256)
  })

  it('build/icon.icns holds PNG entries whose dimensions match their type', () => {
    const bytes = readFileSync(ICNS_PATH)
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('icns')
    expect(bytes.readUInt32BE(4)).toBe(bytes.length)

    const expected = new Map([
      ['icp4', 16],
      ['icp5', 32],
      ['icp6', 64],
      ['ic07', 128],
      ['ic08', 256],
      ['ic09', 512],
      ['ic10', 1024],
    ])
    let offset = 8
    while (offset < bytes.length) {
      const type = bytes.subarray(offset, offset + 4).toString('latin1')
      const length = bytes.readUInt32BE(offset + 4)
      const size = expected.get(type)
      expect(size, `unexpected ICNS entry ${type}`).toBeDefined()
      expect(pngDimensions(bytes.subarray(offset + 8, offset + length))).toEqual({
        width: size,
        height: size,
      })
      offset += length
    }
    expect(offset).toBe(bytes.length)
  })
})

interface BuilderConfig {
  readonly mac?: { readonly icon?: unknown }
  readonly win?: { readonly icon?: unknown }
  readonly linux?: { readonly icon?: unknown }
  readonly extraResources?: readonly unknown[]
}

// js-yaml is a transitive dependency (via electron-updater), not a direct one, and
// this slice adds none: resolve it from electron-updater's own location.
const loadBuilderConfig = (): BuilderConfig => {
  const fromUpdater = createRequire(
    resolve(dirname(createRequire(import.meta.url).resolve('electron-updater')), 'x.js'),
  )
  const yaml = fromUpdater('js-yaml') as { load(input: string): unknown }
  return yaml.load(readFileSync(BUILDER_CONFIG_PATH, 'utf8')) as BuilderConfig
}

describe('electron-builder.yml icons (A4, A5)', () => {
  it('names an explicit icon for each platform', () => {
    const config = loadBuilderConfig()
    expect({
      mac: config.mac?.icon,
      win: config.win?.icon,
      linux: config.linux?.icon,
    }).toEqual({
      mac: 'build/icon.icns',
      win: 'build/icon.ico',
      linux: 'build/icon.png',
    })
  })

  it('ships build/icon.png as resources/icon.png for the window icon', () => {
    expect(loadBuilderConfig().extraResources).toContainEqual({
      from: 'build/icon.png',
      to: 'icon.png',
    })
  })
})
