// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CanonicalJsonError, type CanonicalValue, canonicalJson } from './canonical-json'

const errorCode = (value: CanonicalValue): string => {
  try {
    canonicalJson(value)
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      return error.code
    }
    throw error
  }
  throw new Error('expected canonicalJson to reject the value')
}

describe('canonicalJson', () => {
  it('sorts object keys at every depth and keeps array order', () => {
    expect(canonicalJson({ z: 1, a: { y: [3, 1, 2], b: null } })).toBe(
      [
        '{',
        '  "a": {',
        '    "b": null,',
        '    "y": [',
        '      3,',
        '      1,',
        '      2',
        '    ]',
        '  },',
        '  "z": 1',
        '}',
      ].join('\n'),
    )
  })

  it('renders empty containers inline', () => {
    expect(canonicalJson({ empty: {}, list: [] })).toBe('{\n  "empty": {},\n  "list": []\n}')
  })

  it('keeps unicode readable and orders keys by code point', () => {
    const text = canonicalJson({ '😀': 'grin', é: 'accent', Z: 'upper', 中: 'cjk' })
    expect(text).toContain('"😀": "grin"')
    expect(text).toContain('"é": "accent"')
    expect(text).toContain('"中": "cjk"')
    // U+005A < U+00E9 < U+4E2D < U+1F600 by code point.
    expect(text.indexOf('"Z"')).toBeLessThan(text.indexOf('"é"'))
    expect(text.indexOf('"é"')).toBeLessThan(text.indexOf('"中"'))
    expect(text.indexOf('"中"')).toBeLessThan(text.indexOf('"😀"'))
  })

  it('keeps every digit of a bigint', () => {
    expect(canonicalJson(9007199254740993n)).toBe('9007199254740993')
    expect(canonicalJson({ id: -123456789012345678901234567890n })).toBe(
      '{\n  "id": -123456789012345678901234567890\n}',
    )
  })

  it('normalizes dates to epoch milliseconds', () => {
    expect(canonicalJson(new Date('2026-01-02T03:04:05.678Z'))).toBe('1767323045678')
    expect(canonicalJson(new Date(0))).toBe('0')
  })

  it('omits undefined properties and turns array holes into null', () => {
    expect(canonicalJson({ keep: 1, drop: undefined, list: [1, undefined, 3] })).toBe(
      '{\n  "keep": 1,\n  "list": [\n    1,\n    null,\n    3\n  ]\n}',
    )
    expect(canonicalJson(undefined)).toBe('null')
  })

  it('treats sparse array holes as null', () => {
    const sparse: CanonicalValue[] = Array(3)
    sparse[0] = 1
    sparse[2] = 3
    expect(canonicalJson(sparse)).toBe('[\n  1,\n  null,\n  3\n]')
  })

  it('uses one stable number format', () => {
    const cases: [number, string][] = [
      [0.1, '0.1'],
      [1.5, '1.5'],
      [123.45, '123.45'],
      [1e20, '100000000000000000000'],
      [1e21, '1e+21'],
      [1e-6, '0.000001'],
      [1e-7, '1e-7'],
      [1.23e-7, '1.23e-7'],
      [-0, '0'],
      [-2.5, '-2.5'],
    ]
    for (const [value, expected] of cases) {
      expect(canonicalJson(value)).toBe(expected)
    }
  })

  it('escapes only what JSON requires', () => {
    expect(
      canonicalJson({ quote: '"', slash: 'a/b', control: '\u0000\u0001\t\n', backslash: '\\' }),
    ).toBe(
      '{\n  "backslash": "\\\\",\n  "control": "\\u0000\\u0001\\t\\n",\n  "quote": "\\"",\n  "slash": "a/b"\n}',
    )
  })

  it('escapes lone surrogates so the output is valid UTF-8', () => {
    expect(canonicalJson('\ud800')).toBe('"\\ud800"')
    expect(canonicalJson('👍')).toBe('"👍"')
  })

  it('rejects non-finite numbers, invalid dates and cycles', () => {
    expect(errorCode(Number.NaN)).toBe('non-finite-number')
    expect(errorCode(Number.POSITIVE_INFINITY)).toBe('non-finite-number')
    expect(errorCode(new Date('not a date'))).toBe('invalid-date')

    const cyclic: { self?: CanonicalValue } = {}
    cyclic.self = cyclic
    expect(errorCode(cyclic)).toBe('cycle')
  })

  it('round-trips JSON-safe values through JSON.parse', () => {
    const values: CanonicalValue[] = [
      { b: [1, 2, { d: null }], a: 'x' },
      ['', ' ', 'héllo', '👍'],
      [true, false, null],
      [0.1, 1e21, 1e-7, 42],
    ]
    for (const value of values) {
      expect(JSON.parse(canonicalJson(value))).toEqual(value)
    }
  })
})
