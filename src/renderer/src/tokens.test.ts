/// <reference types="node" />
// Token and face-rule guard for slice B1 of #106. The expected values live in
// __fixtures__/tokens-parity.json, which was extracted from the v0.1.2 stylesheet
// (frontend/src/index.css at 7e794ae2) by the same throwaway generator as the face golden.
// The stylesheet is read as text from disk (Vitest blanks CSS imports, even ?raw): no CSS parser
// dependency.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import tokens from './__fixtures__/tokens-parity.json'

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.css'), 'utf8')

// ---- tiny CSS reader -----------------------------------------------------------------------

interface Rule {
  selector: string
  body: string
  /** The at-rule prelude this rule sits in, e.g. "@media (prefers-reduced-motion: reduce)". */
  within: string | null
}

const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '')

/** Collapse whitespace runs, then drop spaces around structural punctuation and before `!`. */
const norm = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .replace(/ ?([{};:,]) ?/g, '$1')
    .replace(/ !/g, '!')
    .trim()

/**
 * Canonical form for comparing values with the source: `norm`, lower-cased (Biome lower-cases hex),
 * and numbers re-printed (Biome rewrites `.10` as `0.1`). The repo formats CSS with Biome, so a
 * byte-exact comparison would force the port to bypass the formatter.
 */
const canon = (text: string): string =>
  norm(text)
    .toLowerCase()
    .replace(/#[0-9a-f]{3,8}\b|(\d*\.\d+|\d+)/g, (m, num: string | undefined) =>
      num === undefined ? m : String(Number(num)),
    )

const stripTrailingSemicolon = (text: string): string => text.replace(/;$/, '')

/** Split `text` into top-level `prelude { body }` blocks (string-aware); statements ending in `;` are skipped. */
function blocks(text: string): { prelude: string; body: string }[] {
  const out: { prelude: string; body: string }[] = []
  let start = 0
  let i = 0
  let quote: string | null = null
  let depth = 0
  let prelude = ''
  let bodyStart = 0
  while (i < text.length) {
    const ch = text[i] as string
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '{') {
      if (depth === 0) {
        prelude = text.slice(start, i).trim()
        bodyStart = i + 1
      }
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        out.push({ prelude, body: text.slice(bodyStart, i) })
        start = i + 1
      }
    } else if (ch === ';' && depth === 0) {
      start = i + 1
    }
    i++
  }
  return out
}

function readRules(text: string, within: string | null = null): Rule[] {
  const rules: Rule[] = []
  for (const { prelude, body } of blocks(stripComments(text))) {
    if (prelude.startsWith('@media') || prelude.startsWith('@supports')) {
      rules.push(...readRules(body, prelude))
    } else if (!prelude.startsWith('@')) {
      rules.push({ selector: canon(prelude), body, within })
    }
  }
  return rules
}

/** Custom properties and color-scheme declared by the rules whose selector mentions `:root`. */
function rootDeclarations(rules: Rule[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rule of rules) {
    if (rule.within !== null || !rule.selector.split(',').some((s) => s.startsWith(':root')))
      continue
    for (const m of stripComments(rule.body).matchAll(/(--[\w-]+|color-scheme)\s*:([^;]*);?/g)) {
      const [, name, value] = m
      if (name !== undefined && value !== undefined) out[name] = canon(value)
    }
  }
  return out
}

const rules = readRules(css)
const rootVars = rootDeclarations(rules)
const faceRules = rules.filter((r) => r.selector.split(',').some((s) => s.includes('.face-')))

// ---- the reader itself must not be vacuous ---------------------------------------------------

describe('css reader (self-check)', () => {
  const sample = `
    @import "tailwindcss";
    @theme { --font-sans: "a;b{c}"; }
    :root { --x: #fff; }
    .a, .face-x { color: #fff; }
    @media (prefers-reduced-motion: reduce) { .face-box,.face-eye { transition:none!important } }
  `
  it('reads rules, nested media rules and ignores braces inside strings', () => {
    const r = readRules(sample)
    expect(r.map((x) => x.selector)).toStrictEqual([':root', '.a,.face-x', '.face-box,.face-eye'])
    expect(r[2]?.within).toContain('prefers-reduced-motion')
    expect(rootDeclarations(r)).toStrictEqual({ '--x': '#fff' })
  })
})

// ---- the stylesheet --------------------------------------------------------------------------

describe('index.css keeps the Tailwind entry', () => {
  it('is read from disk and not empty', () => {
    expect(css.length).toBeGreaterThan(0)
  })

  it('still imports tailwindcss', () => {
    expect(css).toMatch(/@import\s+["']tailwindcss["']/)
  })
})

describe('Unkey token block', () => {
  it('golden was extracted from the pinned source', () => {
    expect(tokens.sourceSha.startsWith('7e794ae2')).toBe(true)
  })

  for (const [name, value] of Object.entries(tokens.unkey)) {
    it(`${name} is ${value}`, () => {
      expect(rootVars[name]).toBe(canon(value))
    })
  }

  it('carries every colour token the face and brand row need', () => {
    for (const name of [
      '--canvas',
      '--surface',
      '--surface-2',
      '--surface-3',
      '--rule',
      '--rule-strong',
      '--text',
      '--heading',
      '--accent',
      '--focus',
    ]) {
      expect(rootVars[name], name).toBeDefined()
    }
  })

  it('declares the dark colour scheme', () => {
    expect(rootVars['color-scheme']).toBe('dark')
  })

  it('leaves out the data-URL and gradient tokens', () => {
    for (const name of tokens.omittedFromTarget) {
      expect(rootVars[name], name).toBeUndefined()
      expect(css).not.toContain(`${name}:`)
    }
    expect(css).not.toContain('data:image')
  })

  it('does not carry the Coforge or Momentuum themes', () => {
    expect(css).not.toMatch(/data-theme\s*=\s*["']?(coforge|momentuum)/i)
  })
})

describe('geometry block', () => {
  for (const [name, value] of Object.entries(tokens.geometry)) {
    it(`${name} is ${value}`, () => {
      expect(rootVars[name]).toBe(canon(value))
    })
  }

  it('has the load-bearing values spelled out', () => {
    expect(rootVars['--r-card']).toBe('8px')
    expect(rootVars['--r-control']).toBe('6px')
    expect(rootVars['--r-inner']).toBe('4px')
    expect(rootVars['--r-pill']).toBe('6px')
    expect(rootVars['--dur']).toBe('120ms')
    expect(rootVars['--font-display']).toBe('var(--font-heading)')
    expect(rootVars['--heading-weight']).toBe('560')
  })
})

// Radius tokens added after the v0.1.2 extraction (#109): the renderer's field, panel and modal
// radii had no token, so they were hard-coded as rounded-[10|14|18px]. They are NOT in
// tokens-parity.json on purpose: that fixture is the generator output pinned to `sourceSha`, its
// header says never hand-edit, and a hand-added key would make the provenance claim false. The
// guard above stays untouched; this map is the additive expected-values entry.
const addedAfterExtraction = { '--r-field': '10px', '--r-panel': '14px', '--r-modal': '18px' }

describe('radius tokens added after the v0.1.2 extraction', () => {
  for (const [name, value] of Object.entries(addedAfterExtraction)) {
    it(`${name} is ${value}`, () => {
      expect(rootVars[name]).toBe(canon(value))
    })

    it(`${name} is not smuggled into the extracted fixture`, () => {
      expect(Object.keys(tokens.geometry)).not.toContain(name)
    })
  }
})

describe('face rules', () => {
  const byExact = (selector: string) =>
    rules.filter((r) => r.within === null && r.selector === selector)

  for (const selector of [
    '.face-slot',
    '.face-box',
    '.face-box.face-sm',
    '.face-eyes',
    '.face-eye',
  ]) {
    it(`${selector} exists`, () => {
      expect(byExact(selector).length).toBeGreaterThan(0)
    })
  }

  it('.face-sm is styled (size variant and its eyes)', () => {
    const selectors = rules.map((r) => r.selector)
    expect(selectors).toContain('.face-sm .face-eyes')
    expect(selectors).toContain('.face-sm .face-eye')
  })

  // `.face-modal-title` (source line ~1015) is intentionally not required: no consumer until a modal slot exists.
  const required = Object.entries(tokens.faceRules).filter(([s]) => s !== '.face-modal-title')
  for (const [selector, declarations] of required) {
    it(`${selector} declarations equal the source`, () => {
      const found = byExact(canon(selector))
      expect(found.length, `rule ${selector} missing`).toBeGreaterThan(0)
      const bodies = found.map((r) => stripTrailingSemicolon(canon(r.body)))
      expect(bodies).toContain(stripTrailingSemicolon(canon(declarations)))
    })
  }

  it('reads the face custom properties and semantic tokens, not literals', () => {
    const box = canon(byExact('.face-box')[0]?.body ?? '')
    expect(box).toContain('var(--face-bg,var(--heading))')
    expect(box).toContain('var(--face-radius,var(--r-card))')
    expect(box).toContain('var(--face-eye,var(--canvas))')
  })

  it('finds a non-trivial set of face rules to police', () => {
    expect(faceRules.length).toBeGreaterThanOrEqual(8)
  })

  // Colour literals belong in the token block only. Scope: rules whose selector mentions `.face-`.
  const banned: [string, RegExp][] = [
    ['hex colour', /#[0-9a-fA-F]{3,8}\b/],
    ['rgb()/rgba()', /\brgba?\s*\(/i],
    [
      'hsl()/hwb()/lab()/lch()/oklab()/oklch()/color()',
      /\b(hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/i,
    ],
    ['gradient', /gradient\s*\(/i],
  ]
  for (const [label, re] of banned) {
    it(`no ${label} inside any .face-* rule`, () => {
      const offenders = faceRules.filter((r) => re.test(stripComments(r.body)))
      expect(offenders.map((r) => r.selector)).toStrictEqual([])
    })
  }

  it('the ban would catch a violation (guard is not vacuous)', () => {
    const [bad] = readRules(
      '.face-box{background:#fff}.face-eye{background:linear-gradient(red,blue)}',
    )
    expect(bad && banned[0]?.[1].test(bad.body)).toBe(true)
    expect(/gradient\s*\(/i.test('background:radial-gradient(red,blue)')).toBe(true)
  })

  it('the token block still holds hex (the ban is scoped to face rules)', () => {
    expect(css).toMatch(/--canvas\s*:\s*#060609/i)
  })
})

describe('reduced motion', () => {
  const frozen = rules.filter(
    (r) =>
      r.within !== null &&
      /prefers-reduced-motion\s*:\s*reduce/.test(r.within) &&
      r.selector.includes('.face-box') &&
      r.selector.includes('.face-eye'),
  )

  it('freezes .face-box and .face-eye transitions under prefers-reduced-motion: reduce', () => {
    expect(frozen.length).toBeGreaterThan(0)
    expect(frozen.map((r) => `${r.selector}{${stripTrailingSemicolon(canon(r.body))}}`)).toContain(
      canon(tokens.reducedMotionRule),
    )
  })

  it('uses transition:none!important so inline brain styles cannot win', () => {
    expect(frozen.some((r) => canon(r.body).includes('transition:none!important'))).toBe(true)
  })
})
