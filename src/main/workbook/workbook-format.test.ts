// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { legacyRowLine, mappedRowLine, moneyFromCents } from './workbook-format'

const cell = (display: string) => ({ display, canonical: display })

describe('workbook-format', () => {
  it('joins mapped display values and drops blanks', () => {
    expect(
      mappedRowLine({
        deal: cell('Acme'),
        region: cell('EU'),
        stage: cell(''),
        amount: cell('12000'),
        close: cell('2026-03-03'),
      }),
    ).toBe('Acme | EU | 12000 | 2026-03-03')
  })

  it('formats legacy lines with exact cents', () => {
    const row = {
      id: 'inv-a',
      text: 'Keep row',
      amountCents: '-4550',
      updatedAt: '2026-03-01T00:00:00Z',
    }
    expect(legacyRowLine(row)).toBe('inv-a | Keep row | -$45.50')
    expect(legacyRowLine(row, 'removed')).toBe('inv-a | removed | Keep row | -$45.50')
  })

  it('formats cents without a float, including a huge amount', () => {
    expect(moneyFromCents('1234567890123456789055')).toBe('$12345678901234567890.55')
    expect(moneyFromCents('0')).toBe('$0.00')
    expect(moneyFromCents('not-cents')).toBe('not-cents')
  })
})

describe('workbookSourceName', () => {
  it('names the picked file only once a mapping is complete', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { openDatabase } = await import('../database/database')
    const { setWorkbookMapping } = await import('./workbook-mapping')
    const { workbookSourceName } = await import('./workbook-format')
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-format-'))
    const db = openDatabase(dir)
    try {
      const folder = join(dir, 'data')
      setWorkbookMapping(db, folder, {
        filePath: join(folder, 'sales.xlsx'),
        sheet: null,
        columns: null,
      })
      // Picked but unmapped: not yet the workbook the desk reads.
      expect(workbookSourceName(db, folder)).toBe('workbook.csv')
      setWorkbookMapping(db, folder, {
        filePath: join(folder, 'sales.xlsx'),
        sheet: 'Pipeline',
        columns: {
          deal: 'Deal',
          region: 'Region',
          stage: 'Stage',
          amount: 'Amount',
          close: 'Close date',
        },
      })
      expect(workbookSourceName(db, folder)).toBe('sales.xlsx')
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
