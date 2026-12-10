import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve('src/renderer/src/index.css'), 'utf8')

const THEME_IDS = ['unkey', 'coforge', 'momentuum'] as const

/** Every theme must carry at least these tokens; a missing one fails silently at runtime. */
const REQUIRED_TOKENS = [
  '--accent',
  '--accent-text',
  '--accent-tint',
  '--bad',
  '--canvas',
  '--faint',
  '--focus',
  '--font-heading',
  '--heading',
  '--live',
  '--muted',
  '--on-accent',
  '--rule',
  '--rule-strong',
  '--scrim',
  '--surface',
  '--surface-2',
  '--surface-3',
  '--text',
  '--text-2',
] as const

/** Text tokens that must clear WCAG AA (4.5:1) on --surface. */
const AA_TEXT_TOKENS = [
  '--text',
  '--text-2',
  '--muted',
  '--heading',
  '--accent-text',
  '--live',
  '--bad',
] as const

/** Unkey's arrival placeholder is the documented known debt at 2.94:1. */
const UNKEY_FAINT_DEBT = 2.9

/** The custom properties declared in the block carrying `data-theme="<id>"`. */
function themeDeclarations(id: string): Map<string, string> {
  const block = new RegExp(`[^{}]*\\[data-theme="${id}"\\][^{}]*\\{([^{}]*)\\}`).exec(css)?.[1]
  if (!block) {
    throw new Error(`No [data-theme="${id}"] block in index.css`)
  }
  return new Map(
    [...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((match) => [
      match[1] as string,
      (match[2] as string).trim(),
    ]),
  )
}

function parseHex(value: string | undefined): { r: number; g: number; b: number } {
  const match = /^#([0-9a-f]{6})$/i.exec(value ?? '')
  if (!match?.[1]) {
    throw new Error(`Not a solid hex colour: ${value}`)
  }
  const hex = match[1]
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  }
}

function luminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const channel = (value: number): number => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(a: string | undefined, b: string | undefined): number {
  const first = luminance(parseHex(a))
  const second = luminance(parseHex(b))
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

describe('theme tokens', () => {
  it('defines the same custom properties in every theme block as Unkey', () => {
    const master = [...themeDeclarations('unkey').keys()]
    expect(master.length).toBeGreaterThan(0)
    for (const id of THEME_IDS) {
      expect([...themeDeclarations(id).keys()].sort(), `${id} token set`).toEqual(master.sort())
    }
  })

  it('declares each custom property once per theme block', () => {
    for (const id of THEME_IDS) {
      const names = [...themeDeclarations(id).keys()]
      expect(new Set(names).size, `${id} has a duplicate token`).toBe(names.length)
    }
  })

  it('carries the required token set in every theme', () => {
    for (const id of THEME_IDS) {
      const declarations = themeDeclarations(id)
      expect(
        REQUIRED_TOKENS.filter((token) => !declarations.has(token)),
        `${id} is missing tokens`,
      ).toEqual([])
    }
  })

  it('keeps text tokens at WCAG AA on the surface', () => {
    for (const id of THEME_IDS) {
      const declarations = themeDeclarations(id)
      const surface = declarations.get('--surface')
      for (const token of AA_TEXT_TOKENS) {
        expect(contrast(declarations.get(token), surface), `${id} ${token}`).toBeGreaterThanOrEqual(
          4.5,
        )
      }
      expect(
        contrast(declarations.get('--faint'), surface),
        `${id} --faint`,
      ).toBeGreaterThanOrEqual(id === 'unkey' ? UNKEY_FAINT_DEBT : 4.5)
      expect(
        contrast(declarations.get('--on-accent'), declarations.get('--accent')),
        `${id} --on-accent on --accent`,
      ).toBeGreaterThanOrEqual(4.5)
    }
  })
})
