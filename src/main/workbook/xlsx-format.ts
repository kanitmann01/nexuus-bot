/**
 * Number-format resolution for the xlsx grid reader: format codes are
 * resolved ONCE per format id into a small FormatSpec (percent with capped
 * places, date, or plain), so formatting a cell is a lookup, never a rescan
 * of a format string. Style budgets live here, stated once.
 */

export const PLAIN_DECIMAL = /^(-?)(\d*)(?:\.(\d*))?$/

/** Strips quoted literals, bracketed tags and escapes so format tokens can be matched. */
const unquotedFormat = (code: string): string => code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')

/** How many decimals a percent format shows: 0% none, 0.00% two. */
const percentPlaces = (code: string, fmtId: number): number => {
  if (fmtId === 9) return 0
  if (fmtId === 10) return 2
  const match = unquotedFormat(code).match(/0(?:\.(0+))?%/)
  return match?.[1]?.length ?? 0
}

const DATE_FORMAT_IDS = new Set([...Array.from({ length: 9 }, (_, i) => 14 + i), 45, 46, 47])

const isDateFormat = (code: string, fmtId: number): boolean =>
  DATE_FORMAT_IDS.has(fmtId) || /[ymdhs]/i.test(unquotedFormat(code))

/** value times 100, rounded half up to `places` decimals, by string arithmetic only. */
export const percentDisplay = (raw: string, places: number): string => {
  const match = raw.match(PLAIN_DECIMAL)
  if (!match || ((match[2] ?? '') === '' && (match[3] ?? '') === '')) return raw
  const sign = match[1] ?? ''
  const wholePart = match[2] ?? ''
  const fractionPart = match[3] ?? ''
  const point = wholePart.length + 2
  let digits = wholePart + fractionPart
  while (digits.length < point) digits += '0'
  const whole = digits.slice(0, point)
  const rest = digits.slice(point)
  const kept = (rest + '0'.repeat(places)).slice(0, places)
  const roundUp = (rest[places] ?? '0') >= '5'
  let scaled = BigInt(whole + kept === '' ? '0' : whole + kept)
  if (roundUp) scaled += 1n
  const text = scaled.toString().padStart(places + 1, '0')
  const rendered = places === 0 ? text : `${text.slice(0, -places)}.${text.slice(-places)}`
  return `${scaled === 0n ? '' : sign}${rendered}%`
}

/** An Excel date serial as its ISO calendar date; anything else stays as stored. */
export const serialToIsoDate = (raw: string): string => {
  const match = raw.match(PLAIN_DECIMAL)
  if (!match || match[1] === '-') return raw
  const whole = match[2] ?? ''
  if (whole === '') return raw
  const days = BigInt(whole)
  if (days > 3_000_000n) return raw
  const epoch = Date.UTC(1899, 11, 30)
  return new Date(epoch + Number(days) * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Style budgets, stated once. A format code longer than 256 characters is
 * treated as plain (its entry is not honoured): a multi-megabyte formatCode
 * must never be rescanned per cell. At most 512 custom formats and 2048
 * cellXfs entries are read; entries past the caps are plain. Percent places
 * cap at 20, and a numeric cell whose stored text is longer than 64
 * characters displays as stored, bounding every BigInt the formatter builds.
 */
export const MAX_FORMAT_CODE_CHARS = 256
export const MAX_NUM_FORMATS = 512
export const MAX_CELL_FORMATS = 2048
export const MAX_PERCENT_PLACES = 20
/** The styles part may not exceed 1 MiB compressed; larger parts read as plain values. */
export const MAX_STYLES_BYTES = 1024 * 1024

/** One resolved number format: decided once per format id, never rescanned per cell. */
export type FormatSpec =
  | { readonly kind: 'percent'; readonly places: number }
  | { readonly kind: 'date' }
  | { readonly kind: 'plain' }

export const PLAIN_SPEC: FormatSpec = { kind: 'plain' }

export const resolveFormat = (fmtId: number, code: string): FormatSpec => {
  if (code.length > MAX_FORMAT_CODE_CHARS) return PLAIN_SPEC
  if (fmtId === 9 || fmtId === 10 || unquotedFormat(code).includes('%'))
    return {
      kind: 'percent',
      places: Math.min(MAX_PERCENT_PLACES, percentPlaces(code, fmtId)),
    }
  if (isDateFormat(code, fmtId)) return { kind: 'date' }
  return PLAIN_SPEC
}
