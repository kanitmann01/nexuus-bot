/// <reference types="node" />
// Design-language lint for the renderer (#109): the semantic tokens in index.css are the only
// palette, geometry and motion come from tokens, and keyboard focus is always visible. Same
// technique as tokens.test.ts: source and stylesheet are read as text, no parser dependency.
// Each guard names the regression it would have caught; the scanners get a seeded negative control
// so they cannot pass vacuously.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(join(root, 'index.css'), 'utf8')

/** Production renderer sources: .ts/.tsx minus tests, reviews, fixtures and the stylesheet. */
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter(
    (f) =>
      /\.tsx?$/.test(f) &&
      !/\.(test|review)\./.test(f) &&
      !f.split(/[\\/]/).includes('__fixtures__') &&
      f !== 'test-setup.ts',
  )
  .sort()
  .map((f) => ({ file: join('src/renderer/src', f), text: readFileSync(join(root, f), 'utf8') }))

/** `file:line  match` for every hit of `re` (must be global) in `text`. */
function scan(file: string, text: string, re: RegExp): string[] {
  const hits: string[] = []
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(re)) hits.push(`${file}:${i + 1}  ${m[0]}`)
  })
  return hits
}
const scanAll = (re: RegExp): string[] => sources.flatMap((s) => scan(s.file, s.text, re))

/** Quoted string literals (the Tailwind class strings), single line or template. */
function literals(text: string): string[] {
  return text.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) ?? []
}

const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '')
/** CSS with comments gone and whitespace collapsed, so rules can be matched by regex. */
const flat = stripComments(css).replace(/\s+/g, ' ')

/** Bodies of every `@media (prefers-reduced-motion: reduce) { ... }` block (brace-matched). */
function reducedMotionBlocks(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g)) {
    let depth = 1
    let i = (m.index ?? 0) + m[0].length
    const start = i
    while (i < text.length && depth > 0) {
      if (text[i] === '{') depth++
      else if (text[i] === '}') depth--
      i++
    }
    out.push(text.slice(start, i - 1))
  }
  return out
}

describe('the scan covers the renderer', () => {
  it('finds the production components and skips tests, reviews and fixtures', () => {
    const files = sources.map((s) => relative('src/renderer/src', s.file))
    for (const f of [
      'App.tsx',
      'arrival-view.tsx',
      'arrival-gate.tsx',
      'work-view.tsx',
      'inbox-view.tsx',
      'update-panel.tsx',
      'ask-approval-card.tsx',
      'ask-view.tsx',
      'desk-view.tsx',
      'ledger-view.tsx',
      'face/AgentFace.tsx',
    ])
      expect(files, f).toContain(f)
    expect(files.filter((f) => /\.(test|review)\.|__fixtures__/.test(f))).toStrictEqual([])
  })
})

// ---- 1. no literal colour --------------------------------------------------------------------

const COLOUR = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/g

describe('no literal colour outside index.css', () => {
  it('the scanner catches a seeded hex, rgb and hsl (guard is not vacuous)', () => {
    const seeded =
      'a="text-[#a7a49d]" b="bg-[rgb(1_2_3)]" c="border-[hsl(0_0%_0%)]" d="bg-(--surface)"'
    expect(scan('seed', seeded, COLOUR).map((h) => h.split('  ')[1])).toStrictEqual([
      '#a7a49d',
      'rgb(',
      'hsl(',
    ])
    expect(scan('seed', 'text-(--text) bg-[var(--surface-2)]', COLOUR)).toStrictEqual([])
  })

  // Caught: the warm arrival palette (88 values, 57 lines, 7 files) living beside the Unkey tokens.
  it('has no hex, rgb() or hsl() in any renderer source file', () => {
    expect(scanAll(COLOUR)).toStrictEqual([])
  })
})

// ---- 2. no gradients -------------------------------------------------------------------------

const GRADIENT = /(?:linear|radial|conic)-gradient/g

describe('no gradients', () => {
  it('the scanner catches linear, radial and the Tailwind arbitrary form', () => {
    expect(
      scan('seed', 'bg-[linear-gradient(180deg,a,b)] bg-[radial-gradient(a,b)]', GRADIENT),
    ).toHaveLength(2)
  })

  // Caught: card gradients and the radial rail mark (design language P3: quiet instrument).
  it('has no gradient in any renderer source file', () => {
    expect(scanAll(GRADIENT)).toStrictEqual([])
  })
})

// ---- 3. radius comes from tokens -------------------------------------------------------------

const NUMERIC_RADIUS = /rounded(?:-[a-z]{1,2})?-\[\d+(?:\.\d+)?px\]/g

describe('radius comes from tokens', () => {
  it('the scanner catches a numeric radius and lets a token through', () => {
    expect(scan('seed', 'rounded-[14px] rounded-t-[8px]', NUMERIC_RADIUS)).toHaveLength(2)
    expect(scan('seed', 'rounded-[var(--r-panel)] rounded-lg', NUMERIC_RADIUS)).toStrictEqual([])
  })

  // Caught: nine `rounded-[10|14|18|8px]` literals that drifted from the geometry tokens.
  it('has no rounded-[<n>px] in any renderer source file', () => {
    expect(scanAll(NUMERIC_RADIUS)).toStrictEqual([])
  })

  for (const [name, value] of [
    ['--r-field', '10px'],
    ['--r-panel', '14px'],
    ['--r-modal', '18px'],
  ] as const) {
    it(`index.css declares ${name}: ${value}`, () => {
      expect(new RegExp(`${name}\\s*:\\s*${value}\\s*;`).test(flat), `${name}: ${value}`).toBe(true)
    })
  }
})

// ---- 4. focus is visible ---------------------------------------------------------------------

// Rule: a class string may carry `outline-none` (or `outline-hidden`, with any variant prefix)
// only if the SAME string also carries a visible outline or ring on focus: `focus-visible:outline-<x>`,
// `focus:outline-<x>`, `focus-visible:ring…` or `focus:ring…` where <x> is not `none`/`hidden`.
// A bare `focus:border-…` colour swap is not a visible replacement (it can be invisible against
// the neighbouring border), and the global :focus-visible rule cannot be relied on because the
// utility is what suppresses it.
const SUPPRESSES = /(?<![\w-])outline-(?:none|hidden)(?![\w-])/
const VISIBLE_FOCUS = /(?<![\w-])focus(?:-visible)?:(?:outline-(?!none|hidden)|ring)/

const focusViolations = (text: string): string[] =>
  literals(text).filter((l) => SUPPRESSES.test(l) && !VISIBLE_FOCUS.test(l))

describe('focus is visible', () => {
  it('the rule flags a bare outline-none and a border-only focus, and accepts a real ring', () => {
    expect(focusViolations("'px-2 outline-none'")).toHaveLength(1)
    expect(focusViolations("'outline-none focus:border-x'")).toHaveLength(1)
    expect(focusViolations("'outline-none focus-visible:outline-none'")).toHaveLength(1)
    expect(focusViolations("'outline-none focus-visible:outline-2'")).toStrictEqual([])
    expect(focusViolations("'outline-none focus:ring-2'")).toStrictEqual([])
    expect(focusViolations("'px-2 rounded-md'")).toStrictEqual([])
  })

  // Caught: arrival-view.tsx:9, the API-key input that kept only a border-colour change on focus.
  it('no component suppresses the outline without a visible focus replacement', () => {
    const offenders = sources.flatMap((s) => focusViolations(s.text).map((l) => `${s.file}: ${l}`))
    expect(offenders).toStrictEqual([])
  })

  // Caught: no global keyboard focus ring at all, so every cursor-pointer button was unmarked.
  it('index.css has a global :focus-visible rule drawn with --focus', () => {
    const rule = /(?:^|[}\s])\*?:focus-visible\s*\{([^}]*)\}/.exec(flat)
    expect(rule, 'a bare :focus-visible rule').not.toBeNull()
    const body = (rule?.[1] ?? '').replace(/\s+/g, '')
    expect(body).toMatch(/outline(?:-color)?:[^;]*var\(--focus\)/)
    expect(body).toContain('outline-offset:2px')
    expect(body).toMatch(/outline(?:-width)?:[^;]*2px/)
  })
})

// ---- 5. reduced motion -----------------------------------------------------------------------

const MOTION =
  /(?<![\w-])(transition-colors|transition-opacity|transition-transform|transition-shadow|animate-(?:pulse|spin|ping|bounce))(?![\w-])/g
const MOTION_OFF: Record<string, string> = {
  'animate-': 'motion-reduce:animate-none',
  'transition-': 'motion-reduce:transition-none',
}

// Rule: every literal that turns motion on must, in the same string, turn it off again under
// `motion-reduce:` with the matching `transition-none` / `animate-none`. A `motion-reduce:` that
// changes something else does not count.
function motionViolations(text: string): string[] {
  const bad: string[] = []
  for (const l of literals(text)) {
    for (const m of l.matchAll(MOTION)) {
      const off = MOTION_OFF[m[1]?.startsWith('animate-') ? 'animate-' : 'transition-'] as string
      if (!l.includes(off)) bad.push(`${m[1]} without ${off}`)
    }
  }
  return bad
}

describe('reduced motion', () => {
  it('the rule flags unpaired motion and accepts a paired one', () => {
    expect(motionViolations("'transition-colors hover:x'")).toHaveLength(1)
    expect(motionViolations("'animate-pulse motion-reduce:transition-none'")).toHaveLength(1)
    expect(motionViolations("'transition-colors motion-reduce:transition-none'")).toStrictEqual([])
    expect(motionViolations("'animate-pulse motion-reduce:animate-none'")).toStrictEqual([])
  })

  // Caught: four transition-colors and one animate-pulse that ignored the user's motion setting.
  it('every transition-colors / animate-pulse has its motion-reduce: off switch', () => {
    const offenders = sources.flatMap((s) => motionViolations(s.text).map((v) => `${s.file}: ${v}`))
    expect(offenders).toStrictEqual([])
  })

  const blocks = reducedMotionBlocks(flat)

  it('index.css still has the reduced-motion block that freezes the face', () => {
    expect(blocks.some((b) => b.includes('.face-box') && b.includes('.face-eye'))).toBe(true)
  })

  // Caught: the only reduced-motion rule being the face's, leaving the shell animated.
  // The shell rule must be its own rule (tokens.test.ts pins the exact face selector list).
  it('a prefers-reduced-motion: reduce rule covers the shell, not only .face-*', () => {
    const shell = blocks
      .flatMap((b) => [...b.matchAll(/([^{}]+)\{([^}]*)\}/g)])
      .filter(([, sel, body]) => {
        const selectors = (sel ?? '').split(',').map((s) => s.trim())
        return (
          selectors.some((s) => s !== '' && !s.includes('.face-')) &&
          /transition(?:-duration)?\s*:\s*(?:none|0)/.test(body ?? '')
        )
      })
    expect(shell.length).toBeGreaterThan(0)
  })
})

// ---- 6. no transition: all -------------------------------------------------------------------

const TRANSITION_ALL =
  /(?<![\w-])transition-all(?![\w-])|transition\s*:\s*all\b|transition-property\s*:\s*all\b/g

describe('no transition: all', () => {
  it('the scanner catches the utility and the declaration', () => {
    expect(scan('seed', 'a transition-all b transition: all 1s', TRANSITION_ALL)).toHaveLength(2)
    expect(scan('seed', 'transition-colors', TRANSITION_ALL)).toStrictEqual([])
  })

  // Caught: `all` animates layout properties and defeats the reduced-motion neutralising rule's intent.
  it('is absent from renderer source and index.css', () => {
    expect([...scanAll(TRANSITION_ALL), ...scan('index.css', css, TRANSITION_ALL)]).toStrictEqual(
      [],
    )
  })
})

// ---- 7. the global focus ring must not reshape controls ---------------------------------------

/** Declaration body of the bare/universal `:focus-visible` rule in already-flattened CSS, or null. */
const globalFocusBody = (flatCss: string): string | null =>
  /(?:^|[}\s,])\*?:focus-visible\s*\{([^}]*)\}/.exec(flatCss)?.[1] ?? null

/** Problems with the global focus rule body: it must draw a ring and must not touch the radius. */
function focusRuleProblems(body: string | null): string[] {
  if (body === null) return ['no global :focus-visible rule']
  const decls = body
    .split(';')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
  const has = (prop: string): boolean => decls.some((d) => new RegExp(`^${prop}\\s*:`).test(d))
  const problems: string[] = []
  if (!has('outline')) problems.push('missing outline')
  if (!has('outline-offset')) problems.push('missing outline-offset')
  if (decls.some((d) => /^border(?:-[a-z]+)*-radius\s*:/.test(d)))
    problems.push('sets border-radius')
  return problems
}

describe('the global :focus-visible rule does not reshape focused controls', () => {
  it('the checker flags border-radius (even logical corners) and a missing ring, accepts a clean rule', () => {
    expect(
      focusRuleProblems(
        globalFocusBody(
          ':focus-visible { outline: 2px solid red; outline-offset: 2px; border-radius: inherit; }',
        ),
      ),
    ).toStrictEqual(['sets border-radius'])
    expect(
      focusRuleProblems(
        globalFocusBody(':focus-visible { outline: 2px solid red; border-start-start-radius: 0 }'),
      ),
    ).toStrictEqual(['missing outline-offset', 'sets border-radius'])
    expect(
      focusRuleProblems(globalFocusBody(':focus-visible { outline-offset: 2px; }')),
    ).toStrictEqual(['missing outline'])
    expect(focusRuleProblems(globalFocusBody('a { color: red }'))).toStrictEqual([
      'no global :focus-visible rule',
    ])
    expect(
      focusRuleProblems(
        globalFocusBody(':focus-visible { outline: 2px solid red; outline-offset: 2px; }'),
      ),
    ).toStrictEqual([])
  })

  // Caught: an unlayered `border-radius: inherit` here overrode every Tailwind `rounded-*` utility
  // (utilities live in @layer; unlayered CSS wins) and changed the shape of any focused control.
  it('index.css :focus-visible carries outline + outline-offset and sets no border-radius', () => {
    expect(focusRuleProblems(globalFocusBody(flat))).toStrictEqual([])
  })
})

// ---- 8. index.html carries no literal colour --------------------------------------------------

// Shell scan: .ts/.tsx and index.html; public/ standalone SVGs follow asset provenance/licence (design language rule 10).
const html = readFileSync(join(root, '..', 'index.html'), 'utf8')
const HTML_PALETTE = new RegExp(`${COLOUR.source}|${GRADIENT.source}`, 'g')

describe('index.html carries no literal colour or gradient', () => {
  it('the scanner catches a seeded body palette and lets tokens through', () => {
    const seeded =
      '<body class="bg-[#101114] text-[#e8e6e1]" style="color: rgb(1 2 3); background: hsl(0 0% 0%)"><i class="bg-[linear-gradient(a,b)]">'
    expect(scan('seed', seeded, HTML_PALETTE).map((h) => h.split('  ')[1])).toStrictEqual([
      '#101114',
      '#e8e6e1',
      'rgb(',
      'hsl(',
      'linear-gradient',
    ])
    expect(
      scan('seed', '<body class="bg-[var(--canvas)] text-[var(--text)]">', HTML_PALETTE),
    ).toStrictEqual([])
  })

  // Caught: the body's page background and default text colour were hex, because the purge only
  // scanned .ts/.tsx and never looked at the HTML entry.
  it('src/renderer/index.html has no hex, rgb(), hsl() or gradient', () => {
    expect(html.length).toBeGreaterThan(0)
    expect(scan('src/renderer/index.html', html, HTML_PALETTE)).toStrictEqual([])
  })
})
