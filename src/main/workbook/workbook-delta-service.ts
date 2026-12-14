import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type {
  MappedRow,
  Snapshot,
  WorkbookDeltaResult,
  WorkbookMapping,
  WorkbookRow,
} from '../../shared/workbook'
import type { SettingsDatabase } from '../database/settings-repository'
import {
  clearSnapshots,
  listSnapshots,
  pruneSnapshots,
  saveSnapshotIfChanged,
  type WorkbookDatabase,
} from '../database/workbook-snapshot-repository'
import { parseCsvOffThread } from './csv-parse-worker'
import { WorkbookParseError } from './csv-workbook'
import { computeDelta, computeMappedDelta, selectBaseline } from './delta'
import { MAX_WORKBOOK_BYTES, WORKBOOK_FILE_NAMES } from './workbook-files'
import {
  getWorkbookMapping,
  mappingProblem,
  parseCsvGrid,
  projectMappedRows,
  type StoredWorkbookMapping,
  setWorkbookMapping,
  toRendererMapping,
} from './workbook-mapping'
import { type GridCell, parseWorkbookXlsx, readXlsxGrid, readXlsxSheetNames } from './xlsx-workbook'

export { MAX_WORKBOOK_BYTES, MAX_WORKBOOK_CSV_BYTES } from './workbook-files'

/**
 * The saved mapping, or null when there is none. A store that cannot answer
 * degrades to the legacy read: the file errors still surface first, and the
 * snapshot store remains the authority that fails a real database.
 */
const safeMapping = (db: SettingsDatabase, sourcePath: string): StoredWorkbookMapping | null => {
  try {
    return getWorkbookMapping(db, sourcePath)
  } catch {
    return null
  }
}

const isMissingFile = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR')

export type WorkbookDeltaErrorCode =
  | 'no_data_source'
  | 'file_missing'
  // Kept from the CSV-only reader: either format failed to parse.
  | 'invalid_csv'
  | 'file_too_large'
  // The parse worker crashed or timed out; the user's file is not implicated.
  | 'worker_failed'
  // The saved sales mapping no longer fits the workbook; the message is the plain reason.
  | 'mapping_invalid'
export class WorkbookDeltaError extends Error {
  constructor(
    readonly code: WorkbookDeltaErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkbookDeltaError'
  }
}

/** The workbook file to read for a folder: the mapped choice, else the accepted names. */
const resolveSourceFile = (
  sourcePath: string,
  mapping: StoredWorkbookMapping | null,
): { name: string; path: string } | null => {
  if (mapping !== null) {
    return { name: basename(mapping.filePath), path: mapping.filePath }
  }
  for (const name of WORKBOOK_FILE_NAMES) {
    const path = join(sourcePath, name)
    try {
      // Presence only, as the original loop: the size check and the read
      // follow, and a directory read fails as missing there. A failure that
      // is not a missing file (a NUL byte in the path) surfaces as it did.
      statSync(path)
      return { name, path }
    } catch (error) {
      if (!isMissingFile(error)) throw error
      // Missing: try the next accepted name.
    }
  }
  return null
}

const readSourceBytes = async (file: { name: string; path: string }): Promise<Buffer> => {
  if (statSync(file.path).size > MAX_WORKBOOK_BYTES)
    throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
  return readFile(file.path)
}

const asDeltaError = (error: unknown, name: string): WorkbookDeltaError => {
  if (error instanceof WorkbookParseError) {
    if (error.code === 'file_too_large')
      return new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
    if (error.code === 'worker_failed' || error.code === 'worker_timeout')
      return new WorkbookDeltaError(
        'worker_failed',
        `The workbook worker did not finish (${error.code}).`,
      )
    return new WorkbookDeltaError('invalid_csv', `Workbook ${name} is invalid.`)
  }
  return error instanceof WorkbookDeltaError
    ? error
    : new WorkbookDeltaError('invalid_csv', `Workbook ${name} is invalid.`)
}

/** Reads one resolved file as legacy four-column rows, by its extension. */
const parseLegacyBytes = async (name: string, data: Buffer): Promise<WorkbookRow[]> => {
  try {
    if (extname(name).toLowerCase() === '.csv')
      return await parseCsvOffThread(data.toString('utf8'), {
        maxBytes: MAX_WORKBOOK_BYTES,
        byteLength: data.byteLength,
      })
    return parseWorkbookXlsx(data, MAX_WORKBOOK_BYTES)
  } catch (error) {
    throw asDeltaError(error, name)
  }
}

/** Reads one resolved file as a typed grid, by its extension. */
const parseGridBytes = (name: string, data: Buffer, sheet?: string): GridCell[][] => {
  try {
    if (extname(name).toLowerCase() === '.csv') return parseCsvGrid(data.toString('utf8'))
    if (extname(name).toLowerCase() === '.xlsx')
      return readXlsxGrid(data, sheet, MAX_WORKBOOK_BYTES)
    throw new WorkbookDeltaError(
      'mapping_invalid',
      'The chosen file is not a .xlsx or .csv workbook.',
    )
  } catch (error) {
    if (error instanceof WorkbookDeltaError) throw error
    throw asDeltaError(error, name)
  }
}

const isMapped = (
  mapping: StoredWorkbookMapping | null,
): mapping is StoredWorkbookMapping & {
  columns: NonNullable<StoredWorkbookMapping['columns']>
} => mapping !== null && mapping.columns !== null

/** Reads the current mapped rows for a folder, or throws the plain refusal. */
const readMappedRows = async (
  sourcePath: string,
  mapping: StoredWorkbookMapping & { columns: NonNullable<StoredWorkbookMapping['columns']> },
): Promise<MappedRow[]> => {
  const file = resolveSourceFile(sourcePath, mapping)
  if (file === null) throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
  let data: Buffer
  try {
    data = await readSourceBytes(file)
  } catch (error) {
    if (isMissingFile(error))
      throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
    throw error
  }
  const grid = parseGridBytes(file.name, data, mapping.sheet ?? undefined)
  const projected = projectMappedRows(grid, mapping.columns)
  if (!projected.ok) throw new WorkbookDeltaError('mapping_invalid', projected.reason)
  return projected.rows
}

/**
 * Reads and validates the first accepted workbook in `dataSourcePath`, in the
 * same precedence order and with the same error codes as the desk brief. It
 * only reads: no snapshot is captured, so an inspection cannot advance a
 * baseline or touch the user's file.
 */
export const readWorkbookRows = async (dataSourcePath: string): Promise<WorkbookRow[]> => {
  const sourcePath = resolve(dataSourcePath)
  const file = resolveSourceFile(sourcePath, null)
  if (file === null) throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
  let data: Buffer
  try {
    data = await readSourceBytes(file)
  } catch (error) {
    if (error instanceof WorkbookDeltaError) throw error
    if (isMissingFile(error))
      throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
    throw error
  }
  return parseLegacyBytes(file.name, data)
}

/**
 * Reads the local workbook asynchronously; snapshots live only in the app DB.
 * `readOnly` skips capture and retention, so a reader that is not the desk brief (the ask path)
 * cannot advance the baseline the brief is supposed to show.
 *
 * With a saved sales mapping the read is in mapped mode and the delta is over
 * the five mapped display values. Without one it is the legacy four-column
 * read, unchanged. A baseline captured in the other mode is never compared:
 * the mapping change that switched modes cleared it first.
 */
export const readWorkbookDelta = async ({
  db,
  dataSourcePath,
  now,
  readOnly = false,
}: {
  db: WorkbookDatabase & SettingsDatabase
  dataSourcePath: string | null
  now: number
  readOnly?: boolean
}): Promise<WorkbookDeltaResult> => {
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  const sourcePath = resolve(dataSourcePath)
  const mapping = safeMapping(db, sourcePath)
  const mapped = isMapped(mapping)
  const rows = mapped
    ? await readMappedRows(sourcePath, mapping)
    : await readWorkbookRows(sourcePath)
  const result = (snapshots: Snapshot[], first = snapshots.length === 0): WorkbookDeltaResult => {
    const emptyMapped = { added: [], removed: [], changed: [] }
    if (first)
      return mapped
        ? {
            mode: 'mapped',
            status: 'no-baseline',
            baselineCapturedAt: null,
            windowCovered: false,
            delta: emptyMapped,
          }
        : {
            status: 'no-baseline',
            baselineCapturedAt: null,
            windowCovered: false,
            delta: { added: [], removed: [], changed: [] },
          }
    const { snapshot, windowCovered } = selectBaseline(snapshots, now)
    if (!snapshot) throw new Error('Workbook baseline missing')
    if (mapped) {
      const baseline = snapshot.rows.filter(
        (row): row is MappedRow => 'deal' in row && typeof row.deal === 'object',
      )
      if (baseline.length !== snapshot.rows.length)
        return {
          mode: 'mapped',
          status: 'no-baseline',
          baselineCapturedAt: null,
          windowCovered: false,
          delta: emptyMapped,
        }
      return {
        mode: 'mapped',
        status: 'ok',
        baselineCapturedAt: snapshot.capturedAt,
        windowCovered,
        delta: computeMappedDelta(baseline, rows as MappedRow[]),
      }
    }
    const baseline = snapshot.rows.filter(
      (row): row is WorkbookRow => !('deal' in row && typeof row.deal === 'object'),
    )
    if (baseline.length !== snapshot.rows.length)
      return {
        status: 'no-baseline',
        baselineCapturedAt: null,
        windowCovered: false,
        delta: { added: [], removed: [], changed: [] },
      }
    return {
      status: 'ok',
      baselineCapturedAt: snapshot.capturedAt,
      windowCovered,
      delta: computeDelta(baseline, rows as WorkbookRow[]),
    }
  }
  if (readOnly)
    return db.orm.transaction((orm) => {
      const stored = listSnapshots({ orm }, sourcePath)
      return result(stored)
    })
  // Capture and retention must succeed or roll back together.
  return db.orm.transaction((orm) => {
    const transaction = { orm }
    const stored = listSnapshots(transaction, sourcePath)
    const first = stored.length === 0
    const saved = saveSnapshotIfChanged(transaction, now, rows, sourcePath, stored)
    const snapshots = saved ? [...stored, { capturedAt: now, rows }] : stored
    pruneSnapshots(transaction, now, sourcePath, snapshots)
    return result(snapshots, first)
  })
}

/** The bounded preview bounds: about 50 rows by 12 columns. */
export const PREVIEW_MAX_ROWS = 50
export const PREVIEW_MAX_COLUMNS = 12

export interface WorkbookPreview {
  readonly fileName: string | null
  readonly sheets: string[]
  readonly columns: string[]
  readonly rows: string[][]
  readonly mapping: WorkbookMapping | null
}

const previewOf = (
  fileName: string | null,
  sheets: string[],
  grid: GridCell[][],
  mapping: WorkbookMapping | null,
): WorkbookPreview => {
  const columns = (grid[0] ?? []).slice(0, PREVIEW_MAX_COLUMNS).map((cell) => cell.display)
  const rows = grid
    .slice(1, PREVIEW_MAX_ROWS + 1)
    .map((row) => row.slice(0, PREVIEW_MAX_COLUMNS).map((cell) => cell.display))
  // Pad to the header width so every preview row aligns with its column.
  for (const row of rows) while (row.length < columns.length) row.push('')
  return { fileName, sheets, columns, rows, mapping }
}

/**
 * A bounded, read-only look at the chosen workbook for the mapping card: the
 * file name, its sheets, and 50 by 12 display cells. It never writes a
 * snapshot: the only database access is reading the saved mapping.
 */
export const previewWorkbook = async ({
  db,
  dataSourcePath,
  sheet,
}: {
  db: SettingsDatabase
  dataSourcePath: string | null
  sheet?: string | undefined
}): Promise<WorkbookPreview> => {
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  const sourcePath = resolve(dataSourcePath)
  const stored = safeMapping(db, sourcePath)
  const mapping = stored !== null ? toRendererMapping(stored) : null
  const file = resolveSourceFile(sourcePath, stored)
  if (file === null)
    return { fileName: mapping?.fileName ?? null, sheets: [], columns: [], rows: [], mapping }
  let data: Buffer
  try {
    data = await readSourceBytes(file)
  } catch (error) {
    if (isMissingFile(error))
      return { fileName: file.name, sheets: [], columns: [], rows: [], mapping }
    throw error
  }
  const sheets =
    extname(file.name).toLowerCase() === '.xlsx' ? readXlsxSheetNames(data, MAX_WORKBOOK_BYTES) : []
  const wanted = sheet ?? stored?.sheet ?? undefined
  if (wanted !== undefined && sheets.length > 0 && !sheets.includes(wanted))
    throw new WorkbookDeltaError('mapping_invalid', `No sheet named "${wanted}" in the workbook.`)
  const grid = parseGridBytes(file.name, data, wanted)
  return previewOf(file.name, sheets, grid, mapping)
}

const sameMapping = (a: StoredWorkbookMapping | null, b: StoredWorkbookMapping): boolean =>
  a !== null &&
  a.filePath === b.filePath &&
  a.sheet === b.sheet &&
  JSON.stringify(a.columns) === JSON.stringify(b.columns)

/**
 * Saves the mapping for a folder after validating it against the live
 * workbook (sheet exists, every role column is on the header, the amount
 * column carries numbers). A changed mapping, sheet or source file clears
 * the folder's snapshots first, so a new mapping cannot invent a delta.
 * Returns the refusal reason instead of throwing it, for the card to show.
 */
export const saveWorkbookMapping = async ({
  db,
  dataSourcePath,
  mapping,
  now,
}: {
  db: WorkbookDatabase & SettingsDatabase
  dataSourcePath: string | null
  mapping: WorkbookMapping
  now: number
}): Promise<{ ok: true } | { ok: false; reason: string }> => {
  if (dataSourcePath === null) return { ok: false, reason: 'No data source is set.' }
  const sourcePath = resolve(dataSourcePath)
  // The renderer sends the file name only; main resolves it against the saved
  // choice first, then the data folder. The full path never crosses back.
  const previous = safeMapping(db, sourcePath)
  const wantedName = basename(mapping.fileName)
  const filePath =
    previous !== null && basename(previous.filePath) === wantedName
      ? previous.filePath
      : join(sourcePath, wantedName)
  const stored: StoredWorkbookMapping = {
    filePath,
    sheet: mapping.sheet,
    columns: mapping.columns,
  }
  const file = { name: wantedName, path: filePath }
  let data: Buffer
  try {
    data = await readSourceBytes(file)
  } catch (error) {
    if (isMissingFile(error)) return { ok: false, reason: 'Workbook file not found.' }
    if (error instanceof WorkbookDeltaError) return { ok: false, reason: error.message }
    throw error
  }
  let grid: GridCell[][]
  try {
    grid = parseGridBytes(file.name, data, mapping.sheet ?? undefined)
  } catch (error) {
    if (error instanceof WorkbookDeltaError)
      return {
        ok: false,
        reason:
          error.code === 'mapping_invalid' ? error.message : 'The workbook could not be read.',
      }
    throw error
  }
  if (mapping.columns !== null) {
    const problem = mappingProblem(grid, mapping.columns)
    if (problem !== null) return { ok: false, reason: problem }
  }
  db.orm.transaction((orm) => {
    setWorkbookMapping({ orm }, sourcePath, stored, new Date(now))
    if (!sameMapping(previous, stored)) clearSnapshots({ orm }, sourcePath)
  })
  return { ok: true }
}

/**
 * Records the file the user chose for a folder, clearing the baseline when
 * the file changed. The column mapping is kept only when the file is the
 * same one it was saved for. The full path stays in the main process.
 */
export const chooseWorkbookFile = ({
  db,
  dataSourcePath,
  filePath,
  now,
}: {
  db: WorkbookDatabase & SettingsDatabase
  dataSourcePath: string
  filePath: string
  now: number
}): void => {
  const sourcePath = resolve(dataSourcePath)
  const resolvedPath = resolve(filePath)
  const previous = safeMapping(db, sourcePath)
  const next: StoredWorkbookMapping =
    previous !== null && previous.filePath === resolvedPath
      ? previous
      : { filePath: resolvedPath, sheet: null, columns: null }
  db.orm.transaction((orm) => {
    setWorkbookMapping({ orm }, sourcePath, next, new Date(now))
    if (!sameMapping(previous, next)) clearSnapshots({ orm }, sourcePath)
  })
}
