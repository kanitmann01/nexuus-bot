// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { xlsxOf } from './__fixtures__/xlsx-builder'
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
