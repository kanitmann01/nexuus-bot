// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { xlsxOf, zipOf } from './__fixtures__/xlsx-builder'
import { WorkbookParseError } from './workbook-row'
import { parseWorkbookXlsx, readXlsxGrid, readXlsxSheetNames } from './xlsx-workbook'

/**
 * styles.xml with, in cellXfs order: 0 general, 1 percent 0% (built-in 9),
 * 2 date (built-in 14), 3 custom percent 0.00% (164), 4 custom date code.
 * A cellStyleXfs entry sits first so a reader that counts the wrong xf list
 * would shift every index.
 */
const STYLES = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  '<cellStyleXfs count="1"><xf numFmtId="9" applyNumberFormat="1"/></cellStyleXfs>',
  '<numFmts count="2">',
  '<numFmt numFmtId="164" formatCode="0.00%"/>',
  '<numFmt numFmtId="165" formatCode="yyyy-mm-dd"/>',
  '</numFmts>',
  '<cellXfs count="5">',
  '<xf numFmtId="0"/>',
  '<xf numFmtId="9" applyNumberFormat="1"/>',
  '<xf numFmtId="14" applyNumberFormat="1"/>',
  '<xf numFmtId="164" applyNumberFormat="1"/>',
  '<xf numFmtId="165" applyNumberFormat="1"/>',
  '</cellXfs>',
  '</styleSheet>',
].join('')

const serialOf = (isoDate: string): string =>
  String(Math.round((Date.parse(isoDate) - Date.UTC(1899, 11, 30)) / 86_400_000))

const salesWorkbook = () =>
  xlsxOf(
    [
      {
        name: 'Pipeline',
        rows: [
          ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Win chance'],
          [
            'Acme',
            'EU',
            'Open',
            { numeric: '12345678901234567890.55' },
            { numeric: serialOf('2026-03-03'), style: 4 },
            { numeric: '0.45', style: 1 },
          ],
          [
            'Beta',
            'US',
            'Won',
            { numeric: '12000.5' },
            { numeric: serialOf('2026-04-01'), style: 2 },
            { numeric: '0.456', style: 3 },
          ],
        ],
      },
      {
        name: 'Archive',
        rows: [['Deal'], ['Old deal']],
      },
    ],
    { stylesXml: STYLES },
  )

describe('readXlsxGrid: percent and date cells as the user sees them', () => {
  it('shows a percent cell as a percentage and keeps the stored number canonical', () => {
    const grid = readXlsxGrid(salesWorkbook())
    const chance = grid[1]?.[5]
    expect(chance).toEqual({ display: '45%', canonical: '0.45', numeric: true })
  })

  it('shows a custom percent format with its decimals', () => {
    const grid = readXlsxGrid(salesWorkbook())
    expect(grid[2]?.[5]?.display).toBe('45.60%')
  })

  it('shows a date serial as an ISO date, not a serial number', () => {
    const grid = readXlsxGrid(salesWorkbook())
    expect(grid[1]?.[4]?.display).toBe('2026-03-03')
    expect(grid[1]?.[4]?.canonical).toBe(serialOf('2026-03-03'))
    expect(grid[2]?.[4]?.display).toBe('2026-04-01')
  })

  it('never converts money to a float: a huge amount keeps every digit', () => {
    const grid = readXlsxGrid(salesWorkbook())
    const amount = grid[1]?.[3]
    expect(amount?.canonical).toBe('12345678901234567890.55')
    expect(amount?.display).toBe('12345678901234567890.55')
    expect(amount?.numeric).toBe(true)
  })

  it('marks shared-string cells as text', () => {
    const grid = readXlsxGrid(salesWorkbook())
    expect(grid[1]?.[0]).toEqual({ display: 'Acme', canonical: 'Acme', numeric: false })
  })

  it('reads the named sheet instead of the first declared tab', () => {
    const grid = readXlsxGrid(salesWorkbook(), 'Archive')
    expect(grid).toHaveLength(2)
    expect(grid[1]?.[0]?.display).toBe('Old deal')
  })

  it('refuses a sheet the workbook does not declare', () => {
    expect(() => readXlsxGrid(salesWorkbook(), 'Missing')).toThrowError(WorkbookParseError)
  })
})

describe('readXlsxSheetNames', () => {
  it('lists the declared tabs in order', () => {
    expect(readXlsxSheetNames(salesWorkbook())).toEqual(['Pipeline', 'Archive'])
  })
})

describe('legacy contract', () => {
  it('still refuses a sales workbook in legacy mode (no id column)', () => {
    const error = (() => {
      try {
        parseWorkbookXlsx(salesWorkbook())
        return null
      } catch (caught) {
        return caught
      }
    })()
    expect(error).toBeInstanceOf(WorkbookParseError)
    expect((error as WorkbookParseError).code).toBe('bad_header')
  })
})

describe('adversarial workbooks stay bounded', () => {
  it('styles bomb: a multi-megabyte format code displays plain within the time budget', () => {
    const bombCode = '0'.repeat(2_000_000)
    const styles = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="',
      bombCode,
      '%"/></numFmts>',
      '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>',
      '</styleSheet>',
    ].join('')
    const rows: ({ numeric: string; style?: number } | string)[][] = [
      ['Deal', 'Chance'],
      ...Array.from({ length: 1000 }, () => ['Acme', { numeric: '0.45', style: 1 }]),
    ]
    const started = Date.now()
    const grid = readXlsxGrid(xlsxOf([{ name: 'S', rows }], { stylesXml: styles }))
    const elapsed = Date.now() - started
    // Over-cap format codes read as plain: the stored number shows, fast.
    expect(grid[1]?.[1]?.display).toBe('0.45')
    expect(grid).toHaveLength(1001)
    expect(elapsed).toBeLessThan(5000)
  }, 15000)

  it('sparse sheet: far-column cells in many rows refuse as too large, quickly', () => {
    const sparseRows: string[][] = [['Deal']]
    for (let i = 0; i < 5000; i++) sparseRows.push([`row-${i}`])
    // Rebuild with an XFD cell on every row via a hand-written sheet part.
    const sheetXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Deal</t></is></c></row>',
      ...Array.from(
        { length: 5000 },
        (_, i) => `<row r="${i + 2}"><c r="XFD${i + 2}" t="inlineStr"><is><t>x</t></is></c></row>`,
      ),
      '</sheetData></worksheet>',
    ].join('')
    const data = zipOf([
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
      {
        name: 'xl/workbook.xml',
        content:
          '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
    ])
    void sparseRows
    const started = Date.now()
    let code: string | null = null
    try {
      readXlsxGrid(data)
    } catch (error) {
      code = error instanceof WorkbookParseError ? error.code : 'other'
    }
    expect(code).toBe('file_too_large')
    expect(Date.now() - started).toBeLessThan(5000)
    // The legacy reader refuses the same sheet the same way.
    expect(() => parseWorkbookXlsx(data)).toThrowError(
      expect.objectContaining({ code: 'file_too_large' }),
    )
  }, 15000)

  it('keeps an unknown DTD entity literal instead of expanding it', () => {
    const data = xlsxOf([{ name: 'S', rows: [['Deal'], ['a &xxe; b']] }], {
      inlineStrings: true,
      noSharedStrings: true,
    })
    const grid = readXlsxGrid(data)
    expect(grid[1]?.[0]?.display).toBe('a &xxe; b')
  })

  it('resolves duplicate zip entries deterministically (last entry wins)', () => {
    const zip = zipOf
    const sheet = (text: string): string =>
      `<worksheet><sheetData><row><c t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`
    const data = zip([
      { name: 'xl/worksheets/sheet1.xml', content: sheet('first') },
      { name: 'xl/worksheets/sheet1.xml', content: sheet('second') },
    ])
    expect(readXlsxGrid(data)[0]?.[0]?.display).toBe('second')
  })

  it('ignores traversal-named entries and never touches the filesystem for them', () => {
    const zip = zipOf
    const data = zip([
      { name: '../../evil.xml', content: '<evil/>' },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<worksheet><sheetData><row><c t="inlineStr"><is><t>safe</t></is></c></row></sheetData></worksheet>',
      },
    ])
    expect(readXlsxGrid(data)[0]?.[0]?.display).toBe('safe')
  })
})

describe('declared sheet names and DOCTYPE handling', () => {
  it('skips a declared sheet name over 255 chars instead of offering it', () => {
    const longName = 'S'.repeat(300)
    const data = zipOf([
      {
        name: 'xl/workbook.xml',
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${longName}" sheetId="1" r:id="rId1"/><sheet name="Pipeline" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<worksheet><sheetData><row><c t="inlineStr"><is><t>skipped</t></is></c></row></sheetData></worksheet>',
      },
      {
        name: 'xl/worksheets/sheet2.xml',
        content:
          '<worksheet><sheetData><row><c t="inlineStr"><is><t>kept</t></is></c></row></sheetData></worksheet>',
      },
    ])
    expect(readXlsxSheetNames(data)).toEqual(['Pipeline'])
    expect(readXlsxGrid(data)[0]?.[0]?.display).toBe('kept')
  })

  it('keeps a DOCTYPE entity literal: no expansion, no hang', () => {
    const sheet =
      '<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY xxe "boom">]>' +
      '<worksheet><sheetData><row><c t="inlineStr"><is><t>a &xxe; b</t></is></c></row></sheetData></worksheet>'
    const data = zipOf([{ name: 'xl/worksheets/sheet1.xml', content: sheet }])
    const started = Date.now()
    const grid = readXlsxGrid(data)
    expect(grid[0]?.[0]?.display).toBe('a &xxe; b')
    expect(Date.now() - started).toBeLessThan(5000)
  })
})
