// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseWorkbookCsv, WorkbookParseError } from './csv-workbook'

/*
 * Stable `WorkbookParseError.code` values (the contract these tests pin):
 *   bad_header     header is not exactly `id,text,amount_cents,updated_at`
 *                  (missing, extra, reordered or misspelled columns, or empty input)
 *   duplicate_id   two data rows share the same id
 *   empty_id       a data row has an empty id
 *   bad_amount     amount_cents is not /^-?\d+$/ (decimals, exponents, blanks, signs...)
 *   bad_timestamp  updated_at is not a valid ISO-8601 UTC instant ending in `Z`
 *   malformed_csv  structurally broken CSV: unterminated quote, or a data row whose
 *                  field count differs from the header
 */

const HEADER = 'id,text,amount_cents,updated_at'
const TS = '2026-03-01T09:00:00Z'

const row = (id: string, text: string, amountCents: string, updatedAt: string) => ({
  id,
  text,
  amountCents,
  updatedAt,
})

const codeOf = (run: () => unknown): string | undefined => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(WorkbookParseError)
    return (error as WorkbookParseError).code
  }
  return undefined
}

describe('parseWorkbookCsv: happy path', () => {
  it('parses a simple workbook in file order', () => {
    const csv = `${HEADER}\nb,Second,200,${TS}\na,First,100,${TS}\n`

    expect(parseWorkbookCsv(csv)).toEqual([
      row('b', 'Second', '200', TS),
      row('a', 'First', '100', TS),
    ])
  })

  it('returns an empty list for a header-only file', () => {
    expect(parseWorkbookCsv(`${HEADER}\n`)).toEqual([])
    expect(parseWorkbookCsv(HEADER)).toEqual([])
  })

  it('accepts a missing trailing newline and ignores a trailing blank line', () => {
    expect(parseWorkbookCsv(`${HEADER}\na,x,1,${TS}`)).toEqual([row('a', 'x', '1', TS)])
    expect(parseWorkbookCsv(`${HEADER}\na,x,1,${TS}\n\n`)).toEqual([row('a', 'x', '1', TS)])
  })

  it('ignores blank and whitespace-only rows anywhere, including before the header', () => {
    const csv = `\n  \n${HEADER}\n\n,,,\na,x,1,${TS}\n \t \nb,y,2,${TS}\n`

    expect(parseWorkbookCsv(csv)).toEqual([row('a', 'x', '1', TS), row('b', 'y', '2', TS)])
  })

  it('treats the amount as a string and never as a number', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\na,x,125000,${TS}\n`)

    expect(typeof parsed?.amountCents).toBe('string')
    expect(parsed?.amountCents).toBe('125000')
  })

  it('keeps amounts beyond 2^53 exact', () => {
    const rows = parseWorkbookCsv(
      [
        HEADER,
        `a,x,9007199254740993,${TS}`,
        `b,x,-9007199254740993,${TS}`,
        `c,x,123456789012345678901234567890,${TS}`,
        // 128 digits: the digit cap from the security re-review. The previous
        // 400-digit fixture asserted unbounded exactness; the cap now refuses
        // overlong amounts as bad_amount instead (see the next test).
        `d,x,${'9'.repeat(128)},${TS}`,
      ].join('\n'),
    )

    expect(rows.map((r) => r.amountCents)).toEqual([
      '9007199254740993',
      '-9007199254740993',
      '123456789012345678901234567890',
      '9'.repeat(128),
    ])
  })

  it('refuses an amount over the 128-digit cap as bad_amount', () => {
    expect(() => parseWorkbookCsv(`${HEADER}\na,x,${'9'.repeat(129)},${TS}\n`)).toThrowError(
      expect.objectContaining({ code: 'bad_amount' }),
    )
  })

  it('accepts negative amounts and zero', () => {
    const rows = parseWorkbookCsv(`${HEADER}\na,refund,-4550,${TS}\nb,none,0,${TS}\n`)

    expect(rows.map((r) => r.amountCents)).toEqual(['-4550', '0'])
  })

  it('keeps the timestamp exactly as written', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\na,x,1,2026-03-29T01:30:00Z\n`)

    expect(parsed?.updatedAt).toBe('2026-03-29T01:30:00Z')
  })
})

describe('parseWorkbookCsv: line endings and BOM', () => {
  it('parses CRLF files the same as LF files', () => {
    const lf = `${HEADER}\na,one,1,${TS}\nb,two,2,${TS}\n`
    const crlf = lf.replaceAll('\n', '\r\n')

    expect(parseWorkbookCsv(crlf)).toEqual(parseWorkbookCsv(lf))
  })

  it('tolerates a UTF-8 byte order mark before the header', () => {
    expect(parseWorkbookCsv(`\uFEFF${HEADER}\na,x,1,${TS}\n`)).toEqual([row('a', 'x', '1', TS)])
  })

  it('tolerates a BOM together with CRLF', () => {
    expect(parseWorkbookCsv(`\uFEFF${HEADER}\r\na,x,1,${TS}\r\n`)).toEqual([row('a', 'x', '1', TS)])
  })

  it('does not leave a carriage return on the last field of a CRLF row', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\r\na,x,1,${TS}\r\n`)

    expect(parsed?.updatedAt).toBe(TS)
  })
})

describe('parseWorkbookCsv: RFC 4180 quoting', () => {
  it('keeps commas inside quoted fields', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\na,"Office chairs, ergonomic",5,${TS}\n`)

    expect(parsed?.text).toBe('Office chairs, ergonomic')
  })

  it('unescapes doubled quotes', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\na,"Refund ""partial""",5,${TS}\n`)

    expect(parsed?.text).toBe('Refund "partial"')
  })

  it('keeps embedded LF newlines in quoted fields', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\na,"Line one\nLine two",5,${TS}\nb,x,1,${TS}\n`)

    expect(parsed?.text).toBe('Line one\nLine two')
  })

  it('keeps embedded CRLF newlines in quoted fields of a CRLF file', () => {
    const csv = `${HEADER}\r\na,"Line one\r\nLine two",5,${TS}\r\nb,x,1,${TS}\r\n`
    const rows = parseWorkbookCsv(csv)

    expect(rows).toHaveLength(2)
    expect(rows[0]?.text).toBe('Line one\r\nLine two')
    expect(rows[1]).toEqual(row('b', 'x', '1', TS))
  })

  it('handles a quoted field that contains only an escaped quote', () => {
    const [parsed] = parseWorkbookCsv(`${HEADER}\na,"""",5,${TS}\n`)

    expect(parsed?.text).toBe('"')
  })

  it('allows quoted id and numeric fields', () => {
    expect(parseWorkbookCsv(`${HEADER}\n"a,1","x","42","${TS}"\n`)).toEqual([
      row('a,1', 'x', '42', TS),
    ])
  })

  it('keeps an empty text field and surrounding spaces as written', () => {
    const rows = parseWorkbookCsv(`${HEADER}\na,,1,${TS}\nb,"  padded  ",2,${TS}\n`)

    expect(rows[0]?.text).toBe('')
    expect(rows[1]?.text).toBe('  padded  ')
  })
})

describe('parseWorkbookCsv: unicode', () => {
  it('preserves accents, CJK, RTL text and emoji (including astral code points)', () => {
    const texts = [
      'Café ☕ order',
      '注文 — 机票',
      'مرحبا بالعالم',
      'Whiteboard markers 🖊️',
      '👩‍👩‍👧‍👦 family',
    ]
    const csv = [HEADER, ...texts.map((t, i) => `id${i},"${t}",1,${TS}`)].join('\n')

    expect(parseWorkbookCsv(csv).map((r) => r.text)).toEqual(texts)
  })

  it('preserves unicode ids', () => {
    expect(parseWorkbookCsv(`${HEADER}\né,x,1,${TS}\n😀,y,2,${TS}\n`).map((r) => r.id)).toEqual([
      'é',
      '😀',
    ])
  })

  it('treats ids that differ only in case as distinct', () => {
    expect(parseWorkbookCsv(`${HEADER}\na,x,1,${TS}\nA,x,1,${TS}\n`)).toHaveLength(2)
  })
})

describe('parseWorkbookCsv: header validation', () => {
  it.each([
    ['empty input', ''],
    ['BOM only', '\uFEFF'],
    ['missing column', 'id,text,amount_cents\na,x,1\n'],
    ['extra column', `${HEADER},extra\na,x,1,${TS},z\n`],
    ['reordered columns', `text,id,amount_cents,updated_at\nx,a,1,${TS}\n`],
    ['misspelled column', `id,text,amount,updated_at\na,x,1,${TS}\n`],
    ['wrong case', `ID,text,amount_cents,updated_at\na,x,1,${TS}\n`],
    ['data row without a header', `a,x,1,${TS}\n`],
  ])('rejects %s with bad_header', (_name, csv) => {
    expect(codeOf(() => parseWorkbookCsv(csv))).toBe('bad_header')
  })
})

describe('parseWorkbookCsv: row validation', () => {
  it('rejects duplicate ids with duplicate_id', () => {
    expect(
      codeOf(() => parseWorkbookCsv(`${HEADER}\na,x,1,${TS}\nb,x,1,${TS}\na,y,2,${TS}\n`)),
    ).toBe('duplicate_id')
  })

  it('rejects an empty id with empty_id', () => {
    expect(codeOf(() => parseWorkbookCsv(`${HEADER}\n,x,1,${TS}\n`))).toBe('empty_id')
    expect(codeOf(() => parseWorkbookCsv(`${HEADER}\n"",x,1,${TS}\n`))).toBe('empty_id')
  })

  it.each([
    ['decimal', '12.50'],
    ['exponent', '1e3'],
    ['empty', ''],
    ['text', 'abc'],
    ['leading plus', '+5'],
    ['lone minus', '-'],
    ['double minus', '--5'],
    ['hex', '0x10'],
    ['thousands separator', '1,000'],
    ['trailing text', '12abc'],
    ['unicode digits', '١٢٣'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
  ])('rejects a %s amount with bad_amount', (_name, amount) => {
    expect(codeOf(() => parseWorkbookCsv(`${HEADER}\na,x,"${amount}",${TS}\n`))).toBe('bad_amount')
  })

  it.each([
    ['empty', ''],
    ['date only', '2026-03-01'],
    ['no zone', '2026-03-01T09:00:00'],
    ['positive offset', '2026-03-01T09:00:00+01:00'],
    ['explicit +00:00 offset', '2026-03-01T09:00:00+00:00'],
    ['negative offset', '2026-03-01T09:00:00-05:00'],
    ['space separator', '2026-03-01 09:00:00Z'],
    ['not a date', 'yesterday'],
    ['impossible day', '2026-02-30T00:00:00Z'],
    ['impossible month', '2026-13-01T00:00:00Z'],
    ['impossible hour', '2026-03-01T24:61:00Z'],
    ['epoch number', '1772355600000'],
  ])('rejects a %s timestamp with bad_timestamp', (_name, timestamp) => {
    expect(codeOf(() => parseWorkbookCsv(`${HEADER}\na,x,1,"${timestamp}"\n`))).toBe(
      'bad_timestamp',
    )
  })

  it.each([
    ['too few fields', `${HEADER}\na,x,1\n`],
    ['too many fields', `${HEADER}\na,x,1,${TS},extra\n`],
    ['unterminated quote', `${HEADER}\na,"never closed,1,${TS}\n`],
  ])('rejects %s with malformed_csv', (_name, csv) => {
    expect(codeOf(() => parseWorkbookCsv(csv))).toBe('malformed_csv')
  })

  it('reports the error as a typed Error subclass with a string code', () => {
    try {
      parseWorkbookCsv(`${HEADER}\na,x,nope,${TS}\n`)
      expect.unreachable('expected a WorkbookParseError')
    } catch (error) {
      expect(error).toBeInstanceOf(Error)
      expect(error).toBeInstanceOf(WorkbookParseError)
      expect((error as WorkbookParseError).code).toBe('bad_amount')
      expect(typeof (error as WorkbookParseError).message).toBe('string')
    }
  })

  it('does not return partial results when a later row is invalid', () => {
    expect(() => parseWorkbookCsv(`${HEADER}\na,x,1,${TS}\nb,x,oops,${TS}\n`)).toThrow(
      WorkbookParseError,
    )
  })
})
