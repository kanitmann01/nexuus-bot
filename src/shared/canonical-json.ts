/**
 * Canonical JSON: one deterministic text form for a value, so the Python
 * oracle and the TypeScript port can be compared byte for byte.
 *
 * The rules (the full spec lives in `harness/README.md`):
 * - object keys are sorted by Unicode code point and `undefined` properties
 *   are omitted;
 * - `undefined` in an array (or at the top level) becomes `null`;
 * - `Date` becomes its epoch milliseconds as an integer;
 * - `bigint` keeps every digit, never rounded through a double;
 * - finite numbers use the shortest round-trip digits, in plain notation for
 *   magnitudes in [1e-6, 1e21) and scientific notation outside it;
 * - strings escape only quotes, backslashes, control characters and lone
 *   surrogates, so every other code point stays readable UTF-8;
 * - non-finite numbers, invalid dates and cycles are rejected.
 */

export type CanonicalValue =
  | null
  | undefined
  | boolean
  | number
  | bigint
  | string
  | Date
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue }

export type CanonicalErrorCode = 'non-finite-number' | 'invalid-date' | 'cycle'

/** A value outside the canonical domain, with a stable machine-readable code. */
export class CanonicalJsonError extends Error {
  readonly code: CanonicalErrorCode

  constructor(code: CanonicalErrorCode, message: string) {
    super(message)
    this.name = 'CanonicalJsonError'
    this.code = code
  }
}

const indent = (depth: number): string => '  '.repeat(depth)

const SHORT_ESCAPES: Readonly<Record<number, string>> = {
  8: '\\b',
  9: '\\t',
  10: '\\n',
  12: '\\f',
  13: '\\r',
}

const hex4 = (codePoint: number): string => codePoint.toString(16).padStart(4, '0')

/**
 * Escape a string the way canonical JSON wants it: the two mandatory escapes,
 * the five short control escapes, `\u00xx` for the other controls, and lone
 * surrogates escaped so the output is always valid UTF-8. Everything else,
 * including astral characters, is emitted as-is.
 */
const quoteString = (value: string): string => {
  let out = '"'
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0
    if (char === '"') {
      out += '\\"'
    } else if (char === '\\') {
      out += '\\\\'
    } else if (codePoint < 0x20) {
      out += SHORT_ESCAPES[codePoint] ?? `\\u${hex4(codePoint)}`
    } else if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      out += `\\u${hex4(codePoint)}`
    } else {
      out += char
    }
  }
  return `${out}"`
}

const codePoints = (value: string): number[] =>
  Array.from(value, (char) => char.codePointAt(0) ?? 0)

/**
 * Compare two strings by Unicode code point, not UTF-16 code unit, so the
 * order matches Python's `sorted()` on astral text.
 */
export const compareCodePoints = (left: string, right: string): number => {
  const a = codePoints(left)
  const b = codePoints(right)
  const shared = Math.min(a.length, b.length)
  for (let index = 0; index < shared; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return a.length - b.length
}

/**
 * Format one finite number from its shortest round-trip representation.
 * The digits come from `String()`, then the text is re-laid-out under the
 * canonical rule so `1e20` and `100000000000000000000` become one string.
 */
const formatNumber = (value: number): string => {
  if (!Number.isFinite(value)) {
    throw new CanonicalJsonError('non-finite-number', `${value} is not valid JSON`)
  }
  if (Object.is(value, -0)) {
    return '0'
  }
  if (Number.isSafeInteger(value)) {
    return String(value)
  }

  const sign = value < 0 ? '-' : ''
  const text = Math.abs(value).toString()
  const [mantissa = '', exponentText] = text.split('e')
  const exponent = exponentText === undefined ? 0 : Number(exponentText)
  const [integerPart = '', fractionPart = ''] = mantissa.split('.')
  const combined = integerPart + fractionPart
  const firstSignificant = combined.search(/[1-9]/)
  if (firstSignificant === -1) {
    return '0'
  }

  const digits = combined.slice(firstSignificant).replace(/0+$/, '')
  const length = digits.length
  // Decimal exponent of the first significant digit (value ~= d.ddd * 10^e).
  const e = integerPart.length - firstSignificant - 1 + exponent

  if (e >= -6 && e < 21) {
    if (e >= length - 1) {
      return sign + digits + '0'.repeat(e - (length - 1))
    }
    if (e >= 0) {
      return `${sign}${digits.slice(0, e + 1)}.${digits.slice(e + 1)}`
    }
    return `${sign}0.${'0'.repeat(-e - 1)}${digits}`
  }

  const coefficient = length === 1 ? digits : `${digits.slice(0, 1)}.${digits.slice(1)}`
  return `${sign}${coefficient}e${e >= 0 ? '+' : ''}${e}`
}

const encodeValue = (value: CanonicalValue, depth: number, stack: Set<object>): string => {
  if (value === null || value === undefined) {
    return 'null'
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }
  if (typeof value === 'number') {
    return formatNumber(value)
  }
  if (typeof value === 'bigint') {
    return value.toString()
  }
  if (typeof value === 'string') {
    return quoteString(value)
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new CanonicalJsonError('invalid-date', 'an invalid Date has no epoch value')
    }
    return formatNumber(value.getTime())
  }

  if (stack.has(value)) {
    throw new CanonicalJsonError('cycle', 'a cyclic value has no finite JSON form')
  }
  stack.add(value)
  try {
    if (Array.isArray(value)) {
      const items = value as readonly CanonicalValue[]
      if (items.length === 0) {
        return '[]'
      }
      const encoded = Array.from(
        items,
        (item) => `${indent(depth + 1)}${encodeValue(item, depth + 1, stack)}`,
      )
      return `[\n${encoded.join(',\n')}\n${indent(depth)}]`
    }

    const record = value as { readonly [key: string]: CanonicalValue }
    const entries: string[] = []
    for (const key of Object.keys(record).sort(compareCodePoints)) {
      const entry = record[key]
      if (entry === undefined) {
        continue
      }
      entries.push(
        `${indent(depth + 1)}${quoteString(key)}: ${encodeValue(entry, depth + 1, stack)}`,
      )
    }
    if (entries.length === 0) {
      return '{}'
    }
    return `{\n${entries.join(',\n')}\n${indent(depth)}}`
  } finally {
    stack.delete(value)
  }
}

/** Render one value as canonical JSON, without a trailing newline. */
export const canonicalJson = (value: CanonicalValue): string => encodeValue(value, 0, new Set())
