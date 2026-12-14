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
