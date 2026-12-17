// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { decimalToCents, type WorkbookRoleColumns } from '../../shared/workbook'
import { mappingProblem, parseCsvGrid, projectMappedRows, suggestColumns } from './workbook-mapping'
import { WorkbookParseError } from './workbook-row'
import type { GridCell } from './xlsx-workbook'

const cell = (text: string, numeric = false): GridCell => ({
  display: text,
  canonical: text,
  numeric,
})

const header = ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Notes']
const columns: WorkbookRoleColumns = {
  deal: 'Deal',
  region: 'Region',
  stage: 'Stage',
  amount: 'Amount',
  close: 'Close date',
}

const grid = (...rows: GridCell[][]): GridCell[][] => [header.map((name) => cell(name)), ...rows]

describe('mappingProblem', () => {
  it('accepts a mapping whose columns are present and whose amount carries numbers', () => {
    const rows = grid([
      cell('Acme'),
      cell('EU'),
      cell('Open'),
      cell('12000', true),
      cell('2026-03-03'),
    ])
    expect(mappingProblem(rows, columns)).toBeNull()
  })

  it('names the missing role and column in a plain sentence', () => {
    const rows = grid([cell('Acme')])
    expect(mappingProblem(rows, { ...columns, stage: 'Phase' })).toBe(
      'The mapped stage column ("Phase") is not on the sheet.',
    )
  })

  // Negative control: a text amount column is refused, never guessed.
  it('refuses a text amount column', () => {
    const rows = grid([
      cell('Acme'),
      cell('EU'),
      cell('Open'),
      cell('about twelve thousand'),
      cell('2026-03-03'),
    ])
    expect(mappingProblem(rows, columns)).toBe(
      'The amount column "Amount" has text where a number belongs. Amounts must be plain numbers.',
    )
  })

  it('refuses an amount column with no numbers at all', () => {
    const rows = grid([cell('Acme'), cell('EU'), cell('Open'), cell(''), cell('2026-03-03')])
    expect(mappingProblem(rows, columns)).toBe('The amount column "Amount" has no numbers.')
  })

  it('skips blank amount cells when later rows carry numbers', () => {
    const rows = grid(
      [cell('Acme'), cell('EU'), cell('Open'), cell(''), cell('2026-03-03')],
      [cell('Beta'), cell('US'), cell('Won'), cell('9000', true), cell('2026-04-01')],
    )
    expect(mappingProblem(rows, columns)).toBeNull()
  })
})

describe('projectMappedRows', () => {
  it('projects only the five mapped columns, in role order, ignoring extras', () => {
    const rows = grid([
      cell('Acme'),
      cell('EU'),
      cell('Open'),
      cell('12000', true),
      cell('2026-03-03'),
      cell('a note'),
    ])
    const projected = projectMappedRows(rows, columns)
    expect(projected.ok).toBe(true)
    if (!projected.ok) return
    expect(projected.rows).toEqual([
      {
        deal: { display: 'Acme', canonical: 'Acme' },
        region: { display: 'EU', canonical: 'EU' },
        stage: { display: 'Open', canonical: 'Open' },
        amount: { display: '12000', canonical: '12000' },
        close: { display: '2026-03-03', canonical: '2026-03-03' },
      },
    ])
  })

  it('preserves duplicate rows instead of merging them', () => {
    const dup = [cell('Acme'), cell('EU'), cell('Open'), cell('12000', true), cell('2026-03-03')]
    const projected = projectMappedRows(grid(dup, dup), columns)
    expect(projected.ok).toBe(true)
    if (!projected.ok) return
    expect(projected.rows).toHaveLength(2)
    expect(projected.rows[0]).toEqual(projected.rows[1])
  })

  it('returns the plain refusal instead of rows for a bad mapping', () => {
    const projected = projectMappedRows(grid([cell('Acme')]), { ...columns, deal: 'Nope' })
    expect(projected).toEqual({
      ok: false,
      reason: 'The mapped deal column ("Nope") is not on the sheet.',
    })
  })
})

describe('suggestColumns', () => {
  it('guesses the five roles from a typical sales header', () => {
    expect(suggestColumns(['Deal name', 'Territory', 'Status', 'Value', 'Close', 'Owner'])).toEqual(
      {
        deal: 'Deal name',
        region: 'Territory',
        stage: 'Status',
        amount: 'Value',
        close: 'Close',
      },
    )
  })
})

describe('decimalToCents', () => {
  it('converts exact decimal text to integer cents without a float', () => {
    expect(decimalToCents('12000.5')).toBe('1200050')
    expect(decimalToCents('-4550')).toBe('-455000')
    expect(decimalToCents('0.45')).toBe('45')
  })

  it('keeps every digit of an amount far beyond Number safe range', () => {
    expect(decimalToCents('12345678901234567890.55')).toBe('1234567890123456789055')
  })

  it('refuses text instead of guessing', () => {
    expect(decimalToCents('about twelve thousand')).toBeNull()
    expect(decimalToCents('')).toBeNull()
  })
})

describe('mappingProblem: every row, every amount (negative controls)', () => {
  const goodRow = (): GridCell[] => [
    cell('Acme'),
    cell('EU'),
    cell('Open'),
    cell('12000', true),
    cell('2026-03-03'),
  ]

  it('refuses a text amount in row 51, past any preview sample', () => {
    const rows = Array.from({ length: 51 }, () => goodRow())
    const last = rows[50]
    if (last) last[3] = cell('twelve thousand')
    expect(mappingProblem(grid(...rows), columns)).toBe(
      'The amount column "Amount" has text where a number belongs. Amounts must be plain numbers.',
    )
  })

  it('refuses an exponent amount even though it reads as a number', () => {
    const rows = grid([
      cell('Acme'),
      cell('EU'),
      cell('Open'),
      cell('1e3', true),
      cell('2026-03-03'),
    ])
    expect(mappingProblem(rows, columns)).toBe(
      'The amount column "Amount" has text where a number belongs. Amounts must be plain numbers.',
    )
  })

  it('refuses a percent-formatted amount: the column must show plain numbers', () => {
    const percent: GridCell = { display: '45%', canonical: '0.45', numeric: true }
    const rows = grid([cell('Acme'), cell('EU'), cell('Open'), percent, cell('2026-03-03')])
    expect(mappingProblem(rows, columns)).toBe(
      'The amount column "Amount" must show plain numbers, not formatted values like percentages or dates.',
    )
  })

  it('refuses a date-formatted amount the same way', () => {
    const dated: GridCell = { display: '2026-03-03', canonical: '46084', numeric: true }
    const rows = grid([cell('Acme'), cell('EU'), cell('Open'), dated, cell('2026-03-03')])
    expect(mappingProblem(rows, columns)).toContain('must show plain numbers')
  })

  it('refuses the same column mapped to two roles', () => {
    const rows = grid(goodRow())
    expect(mappingProblem(rows, { ...columns, region: 'Deal' })).toBe(
      'The region column ("Deal") is also mapped as the deal column. Each role needs its own column.',
    )
  })

  it('refuses a mapped cell over the length cap instead of storing it', () => {
    const long = cell('x'.repeat(4097))
    const rows = grid([long, cell('EU'), cell('Open'), cell('12000', true), cell('2026-03-03')])
    expect(mappingProblem(rows, columns)).toBe(
      'A mapped cell is too long to read safely (over 4096 characters).',
    )
  })
})

describe('parseCsvGrid budgets (negative controls)', () => {
  // Negative control by construction: the pre-budget reader would have
  // materialised every one of these records and returned them as a huge
  // grid. The budget refuses during the parse instead.
  it('refuses a tiny-record CSV past the row budget, quickly', () => {
    const text = `${',\n'.repeat(250_000)}`
    const started = Date.now()
    let code: string | null = null
    try {
      parseCsvGrid(text)
    } catch (error) {
      code = error instanceof WorkbookParseError ? error.code : 'other'
    }
    expect(code).toBe('file_too_large')
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 30000)

  it('refuses a single record past the column cap', () => {
    const text = `${Array.from({ length: 16_385 }, () => 'x').join(',')}\n`
    expect(() => parseCsvGrid(text)).toThrowError(
      expect.objectContaining({ code: 'file_too_large' }),
    )
  })

  it('still parses a normal multi-hundred-row sales CSV', () => {
    const lines = ['Deal,Region,Stage,Amount,Close date']
    for (let i = 0; i < 500; i++) lines.push(`Deal${i},EU,Open,12000,2026-03-03`)
    const grid = parseCsvGrid(`${lines.join('\n')}\n`)
    expect(grid).toHaveLength(501)
    expect(grid[500]?.[0]?.display).toBe('Deal499')
    expect(grid[1]?.[3]?.numeric).toBe(true)
  })
})

describe('parseCsvGrid single-record bound', () => {
  it('refuses one oversized record during the parse', () => {
    const text = `${'x,'.repeat(3_000_000)}\n`
    const started = Date.now()
    expect(() => parseCsvGrid(text)).toThrowError(
      expect.objectContaining({ code: 'file_too_large' }),
    )
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 30000)

  it('parses a quoted multiline field on the mapped path', () => {
    const text = 'Deal,Region,Stage,Amount,Close date\n"Acme\nCorp",EU,Open,12000,2026-03-03\n'
    const grid = parseCsvGrid(text)
    expect(grid[1]?.[0]?.display).toBe('Acme\nCorp')
  })
})

it('refuses ambiguous mapped headers after trimming, but ignores unused duplicates', () => {
  const rows = parseCsvGrid(
    'Deal,Region,Stage,Amount,Close date, Amount \nA,EU,Open,2,2026-01-01,20000\n',
  )
  expect(mappingProblem(rows, columns)).toMatch(/amount column .*more than once/)
  const extras = parseCsvGrid(
    'Deal,Region,Stage,Amount,Close date,Info,Info\nA,EU,Open,2,2026-01-01,B,C\n',
  )
  expect(mappingProblem(extras, columns)).toBeNull()
  expect(mappingProblem(extras, { ...columns, deal: '  ' })).toContain('deal')
})

it('ignores rows containing only notes outside the five mapped columns', () => {
  const sales = parseCsvGrid(
    'Deal,Region,Stage,Amount,Close date,Notes\nA,EU,Open,2,2026-01-01,x\n,,,,,Follow up\n',
  )
  const projected = projectMappedRows(sales, columns)
  expect(projected.ok && projected.rows.map((row) => row.deal.display)).toEqual(['A'])
})
