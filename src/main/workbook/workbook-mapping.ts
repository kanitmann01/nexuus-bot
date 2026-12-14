import { basename, resolve } from 'node:path'
import { parse } from 'csv-parse/sync'
import { z } from 'zod'
import {
  type MappedRow,
  WORKBOOK_ROLES,
  type WorkbookMapping,
  type WorkbookRole,
  type WorkbookRoleColumns,
  workbookRoleColumnsSchema,
} from '../../shared/workbook'
import {
  deleteSetting,
  getSetting,
  type SettingsDatabase,
  setSetting,
} from '../database/settings-repository'
import { WorkbookParseError } from './workbook-row'
import { emptyGridCell, type GridCell } from './xlsx-workbook'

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

/** A CSV file as typed grid cells; a field is numeric when it reads as a plain number. */
export const parseCsvGrid = (text: string): GridCell[][] => {
  let records: string[][]
  try {
    records = parse(text, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
    }) as string[][]
  } catch {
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

/** How many leading data rows the amount check inspects (the preview bound). */
export const AMOUNT_CHECK_ROWS = 50

const headerCells = (grid: GridCell[][]): string[] =>
  (grid[0] ?? []).map((cell) => cell.display.trim())

const hasRoleColumn = (header: string[], name: string): boolean => header.includes(name.trim())

/**
 * Why a mapping cannot read this grid, in a plain sentence naming the missing
 * role or column, or null when the mapping reads. Shared by save validation
 * and every mapped read, so both refuse with the same words. The amount
 * column must carry numbers: a text amount is refused, never guessed.
 */
export const mappingProblem = (grid: GridCell[][], columns: WorkbookRoleColumns): string | null => {
  const header = headerCells(grid)
  for (const role of WORKBOOK_ROLES) {
    const name = columns[role].trim()
    if (!hasRoleColumn(header, name))
      return `The mapped ${role} column ("${name}") is not on the sheet.`
  }
  const amountIndex = header.indexOf(columns.amount.trim())
  let numbers = 0
  for (const row of grid.slice(1, AMOUNT_CHECK_ROWS + 1)) {
    const cell = row[amountIndex]
    if (!cell || cell.display.trim() === '') continue
    if (!cell.numeric)
      return `The amount column "${columns.amount.trim()}" has text where a number belongs. Amounts must be numbers.`
    numbers += 1
  }
  if (numbers === 0)
    return `The amount column "${columns.amount.trim()}" has no numbers in its first ${AMOUNT_CHECK_ROWS} rows.`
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
  const rows = grid.slice(1).map((row) => {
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

/** Header words that suggest each role when a sheet first opens in the mapping card. */
const ROLE_HINTS: Record<WorkbookRole, readonly string[]> = {
  deal: ['deal', 'name', 'opportunity', 'account', 'customer'],
  region: ['region', 'territory', 'area', 'market'],
  stage: ['stage', 'status', 'phase'],
  amount: ['amount', 'value', 'size', 'total', 'price'],
  close: ['close', 'closing', 'closedate', 'close date', 'expected', 'deadline'],
}

/**
 * A first guess at the five columns from a header row, by case-insensitive
 * whole-word hinting. A suggestion only: the user confirms it in the card.
 */
export const suggestColumns = (header: readonly string[]): Partial<WorkbookRoleColumns> => {
  const used = new Set<number>()
  const picked: Partial<WorkbookRoleColumns> = {}
  for (const role of WORKBOOK_ROLES) {
    const hints = ROLE_HINTS[role]
    const at = header.findIndex((cell, index) => {
      if (used.has(index)) return false
      const normalized = cell
        .trim()
        .toLowerCase()
        .replace(/[^a-z ]/g, ' ')
      return hints.some((hint) => normalized.split(/\s+/).includes(hint))
    })
    if (at >= 0) {
      used.add(at)
      picked[role] = header[at] ?? ''
    }
  }
  return picked
}
