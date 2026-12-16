import { basename, resolve } from 'node:path'
import { parse } from 'csv-parse/sync'
import { z } from 'zod'
import {
  decimalToCents,
  type MappedRow,
  WORKBOOK_ROLES,
  type WorkbookMapping,
  type WorkbookRoleColumns,
  workbookRoleColumnsSchema,
} from '../../shared/workbook'

export { suggestColumns } from '../../shared/workbook'

import {
  deleteSetting,
  getSetting,
  type SettingsDatabase,
  setSetting,
} from '../database/settings-repository'
import { WorkbookParseError } from './workbook-row'
import {
  emptyGridCell,
  type GridCell,
  MAX_COLUMNS,
  MAX_SHEET_CELLS,
  MAX_SHEET_ROWS,
} from './xlsx-workbook'

/**
 * The saved sales mapping for a data source folder, kept in the meta table
 * under a key scoped to that folder's resolved path. The stored shape keeps
 * the chosen file's full path in the main process only; the renderer-facing
 * shape (`WorkbookMapping`) carries the file name and nothing more.
 */
export interface StoredWorkbookMapping {
  readonly filePath: string
  readonly sheet: string | null
  readonly columns: WorkbookRoleColumns | null
}

const storedWorkbookMappingSchema = z.strictObject({
  filePath: z.string().min(1),
  sheet: z.string().min(1).nullable(),
  columns: workbookRoleColumnsSchema.nullable(),
})

export const workbookMappingKey = (dataSourcePath: string): string =>
  `workbook_mapping:${resolve(dataSourcePath)}`

/** The saved mapping for a folder, or null when none was saved (or it no longer parses). */
export const getWorkbookMapping = (
  database: SettingsDatabase,
  dataSourcePath: string,
): StoredWorkbookMapping | null => {
  const stored = getSetting(database, workbookMappingKey(dataSourcePath))
  if (stored === null || stored === '') return null
  try {
    return storedWorkbookMappingSchema.parse(JSON.parse(stored) as unknown)
  } catch {
    return null
  }
}

/** Saves a mapping for a folder, replacing any earlier one. */
export const setWorkbookMapping = (
  database: SettingsDatabase,
  dataSourcePath: string,
  mapping: StoredWorkbookMapping,
  now: Date = new Date(),
): void => {
  setSetting(
    database,
    workbookMappingKey(dataSourcePath),
    JSON.stringify(storedWorkbookMappingSchema.parse(mapping)),
    now,
  )
}

/** The renderer-facing mapping: the file name only, never the path. */
export const toRendererMapping = (stored: StoredWorkbookMapping): WorkbookMapping => ({
  fileName: basename(stored.filePath),
  sheet: stored.sheet,
  columns: stored.columns,
})

/** Forgets the mapping for a folder. */
export const clearWorkbookMapping = (database: SettingsDatabase, dataSourcePath: string): void => {
  deleteSetting(database, workbookMappingKey(dataSourcePath))
}

const NUMERIC_TEXT = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

/**
 * The CSV grid budgets: the same constants as the XLSX sheet parser
 * (MAX_SHEET_CELLS / MAX_SHEET_ROWS / MAX_COLUMNS, defined in
 * xlsx-workbook.ts and imported here as the single source), enforced DURING
 * the parse via csv-parse's on_record hook plus its max_record_size bound.
 * A file of tiny records (" ,\n" repeated, millions of lines in a few MB)
 * refuses as file_too_large the moment a budget trips, before any unbounded
 * grid is materialised; a single record over 4 MiB refuses during the parse
 * instead of assembling millions of fields first. The 4 MiB record bound is
 * generous against the mapped cell cap (4096 chars) times the column cap:
 * a legitimate wide sales record is orders of magnitude smaller.
 */
export const MAX_CSV_RECORD_BYTES = 4 * 1024 * 1024

class CsvBudgetExceeded extends Error {}

export const parseCsvGrid = (text: string): GridCell[][] => {
  let slots = 0
  let recordsSeen = 0
  let records: string[][]
  try {
    records = parse(text, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
      max_record_size: MAX_CSV_RECORD_BYTES,
      on_record: (record: string[]) => {
        recordsSeen += 1
        slots += record.length
        if (recordsSeen > MAX_SHEET_ROWS || slots > MAX_SHEET_CELLS || record.length > MAX_COLUMNS)
          throw new CsvBudgetExceeded()
        return record
      },
    }) as string[][]
  } catch (error) {
    if (error instanceof CsvBudgetExceeded) throw new WorkbookParseError('file_too_large')
    // csv-parse's own bound: same plain refusal, raised during the parse.
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      error.code.includes('CSV_MAX_RECORD_SIZE')
    )
      throw new WorkbookParseError('file_too_large')
    throw new WorkbookParseError('malformed_csv')
  }
  return records
    .filter((record) => record.some((field) => field.trim() !== ''))
    .map((record) =>
      record.map((field) => ({
        display: field,
        canonical: field,
        numeric: NUMERIC_TEXT.test(field.trim()),
      })),
    )
}

/**
 * The longest mapped cell text a snapshot may carry, in characters. A longer
 * mapped cell refuses the read plainly instead of being stored: snapshots
 * stay bounded and the refusal names the problem. (The preview truncates at
 * a shorter bound for display; see the delta service.)
 */
export const MAX_MAPPED_CELL_CHARS = 4096

const headerCells = (grid: GridCell[][]): string[] =>
  (grid[0] ?? []).map((cell) => cell.display.trim())

const PLAIN_DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/

/**
 * Why a mapping cannot read this grid, in a plain sentence naming the missing
 * role or column, or null when the mapping reads. Shared by save validation
 * and every mapped read, so both refuse with the same words. Rules, checked
 * over EVERY data row (not a preview sample, so a text amount in row 51
 * refuses exactly like one in row 1):
 *  - each of the five roles needs its own distinct column on the sheet;
 *  - every non-blank amount cell is a plain decimal in both forms: its
 *    canonical text converts exactly to cents (exponent forms refuse) and
 *    its display text is a plain number (percent- or date-formatted amounts
 *    refuse: the amount column must show plain numbers);
 *  - no mapped cell exceeds MAX_MAPPED_CELL_CHARS.
 * A text amount is refused, never guessed.
 */
export const mappingProblem = (grid: GridCell[][], columns: WorkbookRoleColumns): string | null => {
  const header = headerCells(grid)
  const seen = new Map<string, string>()
  for (const role of WORKBOOK_ROLES) {
    const name = columns[role].trim()
    if (name === '') return `Choose a named column for the ${role} role.`
    const index = header.indexOf(name)
    if (index < 0) return `The mapped ${role} column ("${name}") is not on the sheet.`
    if (header.lastIndexOf(name) !== index)
      return `The mapped ${role} column ("${name}") appears more than once. Give it a unique header or choose a different column.`
    const earlier = seen.get(name)
    if (earlier !== undefined)
      return `The ${role} column ("${name}") is also mapped as the ${earlier} column. Each role needs its own column.`
    seen.set(name, role)
  }
  const amountName = columns.amount.trim()
  const amountIndex = header.indexOf(amountName)
  const mappedIndexes = WORKBOOK_ROLES.map((role) => header.indexOf(columns[role].trim()))
  let numbers = 0
  for (const row of grid.slice(1)) {
    for (const index of mappedIndexes) {
      const mapped = row[index]
      if (
        mapped &&
        (mapped.display.length > MAX_MAPPED_CELL_CHARS ||
          mapped.canonical.length > MAX_MAPPED_CELL_CHARS)
      )
        return `A mapped cell is too long to read safely (over ${MAX_MAPPED_CELL_CHARS} characters).`
    }
    const cell = row[amountIndex]
    if (!cell || cell.display.trim() === '') continue
    if (!cell.numeric || decimalToCents(cell.canonical) === null)
      return `The amount column "${amountName}" has text where a number belongs. Amounts must be plain numbers.`
    if (!PLAIN_DECIMAL.test(cell.display.trim()))
      return `The amount column "${amountName}" must show plain numbers, not formatted values like percentages or dates.`
    numbers += 1
  }
  if (numbers === 0) return `The amount column "${amountName}" has no numbers.`
  return null
}

export type Projection =
  | { readonly ok: true; readonly rows: MappedRow[] }
  | { readonly ok: false; readonly reason: string }

/**
 * Reads a grid through a mapping: the five mapped columns in fixed role
 * order, display and canonical per cell. A row shorter than the sheet pads
 * with empty cells. Refused grids come back with the plain reason.
 */
export const projectMappedRows = (grid: GridCell[][], columns: WorkbookRoleColumns): Projection => {
  const problem = mappingProblem(grid, columns)
  if (problem !== null) return { ok: false, reason: problem }
  const header = headerCells(grid)
  const indexes = WORKBOOK_ROLES.map((role) => header.indexOf(columns[role].trim()))
  // A note or subtotal label in an unrelated column must not create a
  // blank deal or a phantom change when the owner edits their notes.
  const rows = grid
    .slice(1)
    .filter((row) => indexes.some((index) => (row[index]?.display.trim() ?? '') !== ''))
    .map((row) => {
      const cells = indexes.map((index) => {
        const cell = index >= 0 ? row[index] : undefined
        return cell
          ? { display: cell.display, canonical: cell.canonical }
          : { display: emptyGridCell.display, canonical: emptyGridCell.canonical }
      })
      return {
        deal: cells[0] ?? { display: '', canonical: '' },
        region: cells[1] ?? { display: '', canonical: '' },
        stage: cells[2] ?? { display: '', canonical: '' },
        amount: cells[3] ?? { display: '', canonical: '' },
        close: cells[4] ?? { display: '', canonical: '' },
      }
    })
  return { ok: true, rows }
}
