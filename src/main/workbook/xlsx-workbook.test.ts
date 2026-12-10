// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { xlsxOf, zipOf } from './__fixtures__/xlsx-builder'
import { WorkbookParseError } from './workbook-row'
import { parseWorkbookXlsx, readXlsxRows } from './xlsx-workbook'

const HEADER = ['id', 'text', 'amount_cents', 'updated_at']
const TS = '2026-03-01T09:00:00Z'
const row = (id: string, text: string, amount: string, updatedAt = TS) => ({
  id,
  text,
  amountCents: amount,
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

describe('readXlsxRows: a real workbook copy', () => {
  const workbook = (): string[][] =>
    readXlsxRows(readFileSync(join(import.meta.dirname, '__fixtures__', 'sample-sales.xlsx')))

  it('reads the same first-sheet rows and amounts v0.1.2 read', () => {
    const rows = workbook()

    expect(rows).toHaveLength(101)
    expect(rows[0]).toEqual(['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Owner'])
    expect(rows[1]).toEqual([
      'Halvorsen Freight renewal',
      'AMER',
      'Prospect',
      '19920.0',
      '2026-01-15',
      'Avery Kim',
    ])
    expect(rows.at(-1)).toEqual([
      'Galen Health support retainer',
      'AMER',
      'Closed Won',
      '131900.0',
      '2026-11-08',
      'Sam Ortiz',
    ])
    expect(rows.every((row) => row.length === 6)).toBe(true)
  })

  it('reads every real cell as non-empty text through the inflate path', () => {
    expect(
      workbook()
        .flat()
        .some((cell) => cell.trim() === ''),
    ).toBe(false)
    expect(workbook().flat()).toContain('Marlow & Finch support retainer')
  })

  it('reads blank, sparse and boolean rows from a generated sheet', () => {
    const data = xlsxOf([
      {
        name: 'Sheet1',
        rows: [[], HEADER, ['a', null, '5', TS], ['b', true, '7', TS]],
      },
    ])

    expect(readXlsxRows(data)).toEqual([HEADER, ['a', '', '5', TS], ['b', 'TRUE', '7', TS]])
  })
})

describe('parseWorkbookXlsx: values', () => {
  it('reads the four columns from a shared-string sheet', () => {
    const data = xlsxOf([
      { name: 'Sheet1', rows: [HEADER, ['a', 'one', '100', TS], ['b', 'two, 2', '-5', TS]] },
    ])

    expect(parseWorkbookXlsx(data)).toEqual([row('a', 'one', '100'), row('b', 'two, 2', '-5')])
  })

  it('reads inline strings when there is no shared string table', () => {
    const data = xlsxOf([{ name: 'Sheet1', rows: [HEADER, ['a', 'Café ☕', '7', TS]] }], {
      inlineStrings: true,
      noSharedStrings: true,
    })

    expect(parseWorkbookXlsx(data)).toEqual([row('a', 'Café ☕', '7')])
  })

  it('preserves unicode and huge numeric amounts exactly, never as a float', () => {
    const data = xlsxOf([
      {
        name: 'Sheet1',
        rows: [
          HEADER,
          ['é', '注文 🖊️', { numeric: '9007199254740993' }, TS],
          ['😀', 'مرحبا', { numeric: '123456789012345678901234567890' }, TS],
        ],
      },
    ])

    expect(parseWorkbookXlsx(data).map((entry) => entry.amountCents)).toEqual([
      '9007199254740993',
      '123456789012345678901234567890',
    ])
    expect(parseWorkbookXlsx(data).map((entry) => entry.id)).toEqual(['é', '😀'])
  })

  it('maps columns by header name, ignoring case, order and extra columns', () => {
    const data = xlsxOf([
      {
        name: 'Sheet1',
        rows: [
          ['Updated_At', 'note', 'ID', 'Amount_Cents', 'Text'],
          [TS, 'ignored', 'a', '42', 'hello'],
        ],
      },
    ])

    expect(parseWorkbookXlsx(data)).toEqual([row('a', 'hello', '42')])
  })

  it('keeps booleans as the text the old reader showed', () => {
    const data = xlsxOf([{ name: 'Sheet1', rows: [HEADER, ['a', true, '1', TS]] }])

    expect(parseWorkbookXlsx(data)[0]?.text).toBe('TRUE')
  })

  it('reads a stored (uncompressed) zip as well as a deflated one', () => {
    const rows = [HEADER, ['a', 'x', '1', TS]]

    expect(parseWorkbookXlsx(xlsxOf([{ name: 'Sheet1', rows }], { stored: true }))).toEqual(
      parseWorkbookXlsx(xlsxOf([{ name: 'Sheet1', rows }])),
    )
  })
})

describe('parseWorkbookXlsx: rows', () => {
  it('tracks columns when a cell omits its reference instead of overwriting column A', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData><row><c><v>a</v></c><c><v>b</v></c><c><v>c</v></c></row></sheetData></worksheet>'

    expect(readXlsxRows(zipOf([{ name: 'xl/worksheets/sheet1.xml', content: sheet }]))).toEqual([
      ['a', 'b', 'c'],
    ])
  })

  it('rejects a column reference beyond Excel’s ceiling instead of allocating it', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData><row><c r="ZZZZZZ1"><v>1</v></c></row></sheetData></worksheet>'

    expect(
      codeOf(() => readXlsxRows(zipOf([{ name: 'xl/worksheets/sheet1.xml', content: sheet }]))),
    ).toBe('malformed_xlsx')
  })

  it('skips blank rows anywhere and pads sparse cells', () => {
    const data = xlsxOf([
      {
        name: 'Sheet1',
        rows: [[], HEADER, [], ['a', null, '5', TS], ['b', 'filled', '7', TS]],
      },
    ])

    expect(parseWorkbookXlsx(data)).toEqual([row('a', '', '5'), row('b', 'filled', '7')])
  })

  it('reads the first declared tab, not the first archive part', () => {
    const data = xlsxOf([
      {
        name: 'Second',
        part: 'worksheets/sheet1.xml',
        rows: [HEADER, ['declared-first', 'x', '1', TS]],
      },
      {
        name: 'First',
        part: 'worksheets/sheet2.xml',
        rows: [HEADER, ['archive-first', 'x', '1', TS]],
      },
    ])

    expect(parseWorkbookXlsx(data).map((entry) => entry.id)).toEqual(['declared-first'])
  })

  it('falls back to archive order when the workbook declaration is absent', () => {
    const sheet = (id: string) =>
      `<?xml version="1.0"?><worksheet><sheetData><row>${HEADER.map(
        (cell, i) =>
          `<c r="${String.fromCharCode(65 + i)}1" t="inlineStr"><is><t>${cell}</t></is></c>`,
      ).join(
        '',
      )}</row><row><c r="A2" t="inlineStr"><is><t>${id}</t></is></c><c r="B2" t="inlineStr"><is><t>x</t></is></c><c r="C2"><v>1</v></c><c r="D2" t="inlineStr"><is><t>${TS}</t></is></c></row></sheetData></worksheet>`
    const data = zipOf([
      { name: 'xl/worksheets/b.xml', content: sheet('b') },
      { name: 'xl/worksheets/a.xml', content: sheet('a') },
    ])

    expect(parseWorkbookXlsx(data).map((entry) => entry.id)).toEqual(['a'])
  })
})

describe('parseWorkbookXlsx: refusals', () => {
  it('rejects a zip bomb with file_too_large instead of inflating it', () => {
    const bomb = ' '.repeat(1024 * 1024)
    const data = zipOf([
      {
        name: 'xl/worksheets/sheet1.xml',
        content: `<worksheet><sheetData>${bomb}</sheetData></worksheet>`,
      },
    ])

    expect(codeOf(() => readXlsxRows(data, 64 * 1024))).toBe('file_too_large')
  })

  it('skips phonetic runs in shared strings', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'
    const strings = '<sst><si><t>Real</t><rPh sb="0" eb="1"><t>Phonetic</t></rPh></si></sst>'
    const data = zipOf([
      { name: 'xl/worksheets/sheet1.xml', content: sheet },
      { name: 'xl/sharedStrings.xml', content: strings },
    ])

    expect(readXlsxRows(data)).toEqual([['Real']])
  })

  it('rejects bytes that are not a zip with malformed_xlsx', () => {
    expect(codeOf(() => parseWorkbookXlsx(Buffer.from('not a workbook')))).toBe('malformed_xlsx')
  })

  it('rejects a zip with no worksheet with malformed_xlsx', () => {
    const data = zipOf([{ name: 'xl/workbook.xml', content: '<workbook/>' }])

    expect(codeOf(() => parseWorkbookXlsx(data))).toBe('malformed_xlsx')
  })

  it('rejects a header without the required columns with bad_header', () => {
    const data = xlsxOf([{ name: 'Sheet1', rows: [['id', 'text', 'amount_cents']] }])

    expect(codeOf(() => parseWorkbookXlsx(data))).toBe('bad_header')
  })

  it('skips phonetic runs in inline strings and survives a self-closing rPh', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData>' +
      '<row><c r="A1" t="inlineStr"><is><t>Real</t><rPh><t>Phonetic</t></rPh></is></c></row>' +
      '<row><c r="A2" t="inlineStr"><is><t>A</t><rPh/><t>B</t></is></c></row>' +
      '</sheetData></worksheet>'

    expect(readXlsxRows(zipOf([{ name: 'xl/worksheets/sheet1.xml', content: sheet }]))).toEqual([
      ['Real'],
      ['AB'],
    ])
  })

  it('does not let a self-closing rPh swallow later shared-string text', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'
    const strings = '<sst><si><t>A</t><rPh/><t>B</t></si></sst>'
    const data = zipOf([
      { name: 'xl/worksheets/sheet1.xml', content: sheet },
      { name: 'xl/sharedStrings.xml', content: strings },
    ])

    expect(readXlsxRows(data)).toEqual([['AB']])
  })

  it('rejects a cell reference with no column letters', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData><row><c r="1"><v>1</v></c></row></sheetData></worksheet>'

    expect(
      codeOf(() => readXlsxRows(zipOf([{ name: 'xl/worksheets/sheet1.xml', content: sheet }]))),
    ).toBe('malformed_xlsx')
  })

  it('scans a large unclosed-tag part in linear time instead of hanging', () => {
    const data = zipOf([
      {
        name: 'xl/sharedStrings.xml',
        content: `<sst><si>${'<t>'.repeat(256 * 1024)}</si></sst>`,
      },
      { name: 'xl/worksheets/sheet1.xml', content: '<worksheet/>' },
    ])
    const started = performance.now()

    expect(codeOf(() => readXlsxRows(data))).toBe('malformed_xlsx')
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  it('rejects a shared-string index past the table with malformed_xlsx', () => {
    const sheet =
      '<?xml version="1.0"?><worksheet><sheetData><row><c r="A1" t="s"><v>9</v></c></row></sheetData></worksheet>'
    const data = zipOf([
      { name: 'xl/worksheets/sheet1.xml', content: sheet },
      { name: 'xl/sharedStrings.xml', content: '<sst><si><t>x</t></si></sst>' },
    ])

    expect(codeOf(() => parseWorkbookXlsx(data))).toBe('malformed_xlsx')
  })

  it.each<[string, string[][]]>([
    [
      'duplicate id',
      [
        ['a', 'x', '1', TS],
        ['a', 'y', '2', TS],
      ],
    ],
    ['empty id', [['', 'x', '1', TS]]],
    ['bad amount', [['a', 'x', '1.5', TS]]],
    ['bad timestamp', [['a', 'x', '1', 'yesterday']]],
  ])('rejects a %s row with its typed code', (_name, rows) => {
    const data = xlsxOf([{ name: 'Sheet1', rows: [HEADER, ...rows] }])

    expect(() => parseWorkbookXlsx(data)).toThrow(WorkbookParseError)
  })

  it('returns no rows for a workbook with only a header', () => {
    expect(parseWorkbookXlsx(xlsxOf([{ name: 'Sheet1', rows: [HEADER] }]))).toEqual([])
  })
})
