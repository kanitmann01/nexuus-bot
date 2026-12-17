import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { isWorkbookPauseMarker } from '../../shared/settings'
import {
  isMappedRow,
  type MappedRow,
  type Snapshot,
  type SnapshotRow,
  WORKBOOK_ROLES,
  type WorkbookDeltaResult,
  type WorkbookMapping,
  type WorkbookRow,
} from '../../shared/workbook'
import {
  DATA_SOURCE_SETTING_KEY,
  getSetting,
  type SettingsDatabase,
} from '../database/settings-repository'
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
  clearWorkbookMapping,
  getWorkbookMapping,
  mappingProblem,
  parseCsvGrid,
  projectMappedRows,
  type StoredWorkbookMapping,
  setWorkbookMapping,
  toRendererMapping,
} from './workbook-mapping'
import {
  type GridCell,
  MissingSheetError,
  parseWorkbookXlsx,
  readXlsxGridDetailed,
  readXlsxSheetNames,
} from './xlsx-workbook'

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

export const SOURCE_CHANGED_MESSAGE =
  'The workbook changed during this read. Refresh and try again.'

export type WorkbookDeltaErrorCode =
  | 'no_data_source'
  | 'source_changed'
  | 'paused'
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

export const workbookReadEpoch = (db: SettingsDatabase): string =>
  getSetting(db, 'workbook_paused') ?? '0'

export const workbookIsPaused = isWorkbookPauseMarker

export const WORKBOOK_PAUSED_MESSAGE = 'Workbook reading is paused. Resume it in Settings.'

export const requireWorkbookActive = (db: SettingsDatabase, expected?: string): string => {
  const epoch = workbookReadEpoch(db)
  if (workbookIsPaused(epoch)) throw new WorkbookDeltaError('paused', WORKBOOK_PAUSED_MESSAGE)
  if (expected !== undefined && expected !== epoch)
    throw new WorkbookDeltaError('source_changed', SOURCE_CHANGED_MESSAGE)
  return epoch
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
      // A directory wearing a workbook name is not a workbook: it falls
      // through to the next accepted name. A failure that is not a missing
      // file (a NUL byte in the path) surfaces as it did.
      if (statSync(path).isFile()) return { name, path }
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

interface GridRead {
  readonly grid: GridCell[][]
  readonly formattingUnreadable: boolean
}

/** Reads one resolved file as a typed grid, by its extension. */
const parseGridDetailed = (name: string, data: Buffer, sheet?: string): GridRead => {
  try {
    if (extname(name).toLowerCase() === '.csv')
      return { grid: parseCsvGrid(data.toString('utf8')), formattingUnreadable: false }
    if (extname(name).toLowerCase() === '.xlsx') {
      const read = readXlsxGridDetailed(data, sheet, MAX_WORKBOOK_BYTES)
      return { grid: read.rows, formattingUnreadable: read.formattingUnreadable }
    }
    throw new WorkbookDeltaError(
      'mapping_invalid',
      'The chosen file is not a .xlsx or .csv workbook.',
    )
  } catch (error) {
    if (error instanceof MissingSheetError)
      throw new WorkbookDeltaError('mapping_invalid', `No sheet named "${sheet}" in the workbook.`)
    if (error instanceof WorkbookDeltaError) throw error
    throw asDeltaError(error, name)
  }
}

const parseGridBytes = (name: string, data: Buffer, sheet?: string): GridCell[][] =>
  parseGridDetailed(name, data, sheet).grid

/**
 * Snapshot caps, stated once: at most 100,000 rows and 64 MiB of stored JSON
 * per snapshot (the same row bound the pairing pass is capped at). A workbook
 * over either refuses plainly instead of being stored.
 */
export const MAX_SNAPSHOT_ROWS = 100_000
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024

/**
 * Per-cell JSON overhead allowance: quoted keys (`"display"`, `"canonical"`),
 * quotes, colons, commas and braces for one mapped cell, rounded up. Legacy
 * rows get one flat allowance for their four quoted keys.
 */
const MAPPED_CELL_OVERHEAD = 48
const LEGACY_ROW_OVERHEAD = 64
const ROW_OVERHEAD = 4
/**
 * The byte length of one string as JSON, upper-bounded without building it,
 * counted per UTF-16 code unit:
 *  - lone surrogates (D800-DFFF) count 6: JSON.stringify escapes each as
 *    \ud800. (A valid astral pair counts 12 here but stringifies raw as
 *    4 UTF-8 bytes, so the bound stays conservative.)
 *  - quote and backslash count 2 (their two-character escapes);
 *  - control characters count 6 (worst case \u00XX);
 *  - everything else counts its UTF-8 byte length (1 below 0x80, 2 below
 *    0x800, else 3).
 * Summing this over every field plus the ASCII overhead constants makes the
 * estimate a true upper bound in BOTH metrics: it is never below
 * Buffer.byteLength(JSON.stringify(rows), 'utf8') and never below
 * JSON.stringify(rows).length, for every input. Plain ASCII text still
 * estimates at roughly its true size, so a 20 MB ordinary file is unaffected.
 */
const jsonTextLength = (text: string): number => {
  let length = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdfff) length += 6
    else if (code < 0x20) length += 6
    else if (code === 0x22 || code === 0x5c) length += 2
    else if (code < 0x80) length += 1
    else if (code < 0x800) length += 2
    else length += 3
  }
  return length
}

const rowTextLength = (row: SnapshotRow): number =>
  isMappedRow(row)
    ? WORKBOOK_ROLES.reduce(
        (sum, role) =>
          sum + jsonTextLength(row[role].display) + jsonTextLength(row[role].canonical),
        0,
      ) +
      WORKBOOK_ROLES.length * MAPPED_CELL_OVERHEAD +
      ROW_OVERHEAD
    : jsonTextLength(row.id) +
      jsonTextLength(row.text) +
      jsonTextLength(row.amountCents) +
      jsonTextLength(row.updatedAt) +
      LEGACY_ROW_OVERHEAD

/**
 * A conservative upper bound, in bytes, on the stored JSON of these rows,
 * computed by walking lengths only: no string is built, so amplified rows
 * (the same long string referenced by many rows) refuse BEFORE any stringify
 * could allocate gigabytes. Stops counting as soon as the bound is exceeded.
 * The threshold it feeds (MAX_SNAPSHOT_BYTES) is genuinely bytes.
 */
export const estimateSnapshotBytes = (
  rows: readonly SnapshotRow[],
  cap: number = MAX_SNAPSHOT_BYTES,
): number => {
  let estimate = 2
  for (const row of rows) {
    estimate += rowTextLength(row) + 1
    if (estimate > cap) return estimate
  }
  return estimate
}

const assertSnapshotSized = (rows: SnapshotRow[]): void => {
  if (rows.length > MAX_SNAPSHOT_ROWS)
    throw new WorkbookDeltaError(
      'file_too_large',
      `The workbook has too many rows to snapshot safely (over ${MAX_SNAPSHOT_ROWS}).`,
    )
  if (estimateSnapshotBytes(rows) > MAX_SNAPSHOT_BYTES)
    throw new WorkbookDeltaError('file_too_large', 'The workbook is too large to snapshot safely.')
  try {
    // Belt and braces: the estimate bounds this stringify, and a RangeError
    // from it still becomes the same plain refusal, never an internal error.
    JSON.stringify(rows)
  } catch (error) {
    if (error instanceof RangeError)
      throw new WorkbookDeltaError(
        'file_too_large',
        'The workbook is too large to snapshot safely.',
      )
    throw error
  }
}

// Pin the active folder and mapping in a single transaction. Reject a stale
// caller before even resolving the file, including when the old file still exists.
const sourceIdentity = (db: SettingsDatabase, sourcePath: string) => {
  const selectedFolder = getSetting(db, DATA_SOURCE_SETTING_KEY)
  if (selectedFolder !== null && resolve(selectedFolder) !== sourcePath)
    throw new WorkbookDeltaError('source_changed', SOURCE_CHANGED_MESSAGE)
  const mapping = getWorkbookMapping(db, sourcePath)
  // A pending picker is not a mapping. Detect atomic replacements even when
  // the editor preserved the old file size and modification time.
  const file = resolveSourceFile(sourcePath, isMapped(mapping) ? mapping : null)
  if (!file) return { mapping, fingerprint: null }
  const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file.path, { bigint: true })
  const fingerprint = JSON.stringify({
    readEpoch: requireWorkbookActive(db),
    selectedFolder,
    mapping,
    path: file.path,
    stat: [dev, ino, size, mtimeNs, ctimeNs].join(':'),
  })
  return { mapping, fingerprint }
}

const beginSourceRead = (db: SettingsDatabase, path: string) => {
  try {
    return db.orm.transaction((orm) => sourceIdentity({ orm }, path))
  } catch (error) {
    if (error instanceof WorkbookDeltaError) throw error
    // Preserve file errors, but never return or store unverified rows.
    return { mapping: safeMapping(db, path), fingerprint: null }
  }
}

const sourceFingerprint = (db: SettingsDatabase, path: string): string | null => {
  try {
    return sourceIdentity(db, path).fingerprint
  } catch {
    return null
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
 * A folder check and a Desk recovery poll must inspect the same source as
 * the next brief. Do not read, advance or prune historical snapshots here.
 */
export const inspectWorkbook = async (db: SettingsDatabase, folder: string): Promise<void> => {
  const epoch = requireWorkbookActive(db)
  const sourcePath = resolve(folder)
  const mapping = safeMapping(db, sourcePath)
  const rows = isMapped(mapping)
    ? await readMappedRows(sourcePath, mapping)
    : await readWorkbookRows(sourcePath)
  assertSnapshotSized(rows)
  requireWorkbookActive(db, epoch)
}

/** The workbook file the freshness watcher must shadow-copy, resolved exactly as a brief read resolves it. */
export interface ResolvedWorkbookSource {
  readonly name: string
  readonly path: string
  readonly mapping: StoredWorkbookMapping | null
}

/**
 * Resolves the workbook file for a folder with exactly the brief read's rule,
 * sharing its `isMapped` predicate and `resolveSourceFile` above: the
 * picker-stored or mapped file only when a mapping with columns is saved
 * (`isMapped`), otherwise the first accepted folder name that is a file.
 * A picked-but-unmapped file (`columns: null`) is therefore ignored here
 * exactly as `readWorkbookDelta` ignores it, so watcher and brief can never
 * name different files. Null when no file exists and none is mapped.
 */
export const resolveWorkbookSource = (
  db: SettingsDatabase,
  dataSourcePath: string,
): ResolvedWorkbookSource | null => {
  const sourcePath = resolve(dataSourcePath)
  const mapping = safeMapping(db, sourcePath)
  const effective = isMapped(mapping) ? mapping : null
  const file = resolveSourceFile(sourcePath, effective)
  return file === null ? null : { name: file.name, path: file.path, mapping: effective }
}

/**
 * Counts the rows in already-read workbook bytes, through the same parsers
 * and mapping projection the delta read uses. The freshness watcher passes
 * shadow-copy bytes here, never the live file. Throws WorkbookDeltaError
 * with the same plain codes as a brief read.
 */
export const countWorkbookRowsInBytes = async (
  name: string,
  data: Buffer,
  mapping: StoredWorkbookMapping | null,
): Promise<number> => {
  if (data.byteLength > MAX_WORKBOOK_BYTES)
    throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
  if (mapping !== null && mapping.columns !== null) {
    const grid = parseGridBytes(name, data, mapping.sheet ?? undefined)
    const projected = projectMappedRows(grid, mapping.columns)
    if (!projected.ok) throw new WorkbookDeltaError('mapping_invalid', projected.reason)
    return projected.rows.length
  }
  return (await parseLegacyBytes(name, data)).length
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
 * A bounded view of current rows, for an owner-selected artifact. Reuse the
 * Desk's saved mapping and race checks, but never read or advance a baseline.
 * The fingerprint and current-check closure stay in main.
 */
export const readWorkbookEvidence = async (db: SettingsDatabase, folder: string, limit: number) => {
  // The presentation picker is an explicit read, not permission to bypass Pause.
  // Keep the same permission epoch through review and save, including a pause/resume.
  const epoch = requireWorkbookActive(db)
  const sourcePath = resolve(folder)
  const { mapping, fingerprint } = beginSourceRead(db, sourcePath)
  const mapped = isMapped(mapping) ? mapping : null
  const file = resolveSourceFile(sourcePath, mapped)
  if (!file) throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
  const rows = mapped
    ? await readMappedRows(sourcePath, mapped)
    : await readWorkbookRows(sourcePath)
  assertSnapshotSized(rows)
  requireWorkbookActive(db, epoch)
  const isCurrent = () => {
    try {
      requireWorkbookActive(db, epoch)
      return fingerprint !== null && sourceFingerprint(db, sourcePath) === fingerprint
    } catch {
      return false
    }
  }
  if (!isCurrent()) throw new WorkbookDeltaError('source_changed', SOURCE_CHANGED_MESSAGE)
  return {
    // Used only in main to identify the reserved fixture after a new mapping.
    filePath: file.path,
    fileName: file.name,
    sheet: mapped?.sheet ?? null,
    available: rows.length,
    rows: rows.slice(0, limit),
    isCurrent,
  }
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
  afterRowsRead,
}: {
  db: WorkbookDatabase & SettingsDatabase
  dataSourcePath: string | null
  now: number
  readOnly?: boolean
  /** Test seam: runs after the rows are read, before any capture transaction. */
  afterRowsRead?: (() => void | Promise<void>) | undefined
}): Promise<WorkbookDeltaResult> => {
  const epoch = db.orm.transaction((orm) => requireWorkbookActive({ orm }))
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  const sourcePath = resolve(dataSourcePath)
  const { mapping, fingerprint } = beginSourceRead(db, sourcePath)
  const mapped = isMapped(mapping)
  const rows = mapped
    ? await readMappedRows(sourcePath, mapping)
    : await readWorkbookRows(sourcePath)
  assertSnapshotSized(rows)
  await afterRowsRead?.()
  db.orm.transaction((orm) => requireWorkbookActive({ orm }, epoch))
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
      const reading = result(listSnapshots({ orm }, sourcePath))
      const current = sourceFingerprint({ orm }, sourcePath)
      if (fingerprint === null || current !== fingerprint)
        throw new WorkbookDeltaError('source_changed', SOURCE_CHANGED_MESSAGE)
      return reading
    })
  // Capture and retention commit together for the same folder, file and
  // mapping. A changed selection inserts nothing and starts fresh next time.
  return db.orm.transaction((orm) => {
    const transaction = { orm }
    const current = sourceFingerprint(transaction, sourcePath)
    if (fingerprint === null || current !== fingerprint) return result([], true)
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
/**
 * The longest preview cell text, in characters. Longer cells truncate with a
 * visible ellipsis (preview is display only; the mapped read refuses cells
 * over its own larger cap instead of truncating snapshot data).
 */
export const PREVIEW_MAX_CELL_CHARS = 512

const truncatePreviewCell = (text: string): string =>
  text.length > PREVIEW_MAX_CELL_CHARS ? `${text.slice(0, PREVIEW_MAX_CELL_CHARS)}…` : text

export interface WorkbookPreview {
  readonly fileName: string | null
  readonly sheets: string[]
  /** The sheet this preview actually read (null for CSV or no file). */
  readonly sheet: string | null
  readonly columns: string[]
  /** Header names only, so the five roles can come from outside the 12-cell preview. */
  readonly mappingColumns?: string[] | undefined
  readonly rows: string[][]
  readonly mapping: WorkbookMapping | null
  /** True when a styles part existed but was over a cap or unreadable, so values show as stored. */
  readonly formattingUnreadable?: boolean | undefined
}

const previewOf = (
  fileName: string | null,
  sheets: string[],
  sheet: string | null,
  grid: GridCell[][],
  mapping: WorkbookMapping | null,
  formattingUnreadable: boolean,
): WorkbookPreview => {
  const columns = (grid[0] ?? [])
    .slice(0, PREVIEW_MAX_COLUMNS)
    .map((cell) => truncatePreviewCell(cell.display))
  const rows = grid
    .slice(1, PREVIEW_MAX_ROWS + 1)
    .map((row) =>
      row.slice(0, PREVIEW_MAX_COLUMNS).map((cell) => truncatePreviewCell(cell.display)),
    )
  // Pad to the header width so every preview row aligns with its column.
  for (const row of rows) while (row.length < columns.length) row.push('')
  // Keep the preview at 50 by 12. The separate list contains no data rows
  // and is bounded by the parser's column cap and the mapping schema.
  const header = grid[0] ?? []
  const mappingColumns = header
    .map((cell) => cell.display.trim())
    .filter((name) => name.length > 0 && name.length <= 255)
  return { fileName, sheets, sheet, columns, rows, mappingColumns, mapping, formattingUnreadable }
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
  const epoch = requireWorkbookActive(db)
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  const sourcePath = resolve(dataSourcePath)
  const stored = safeMapping(db, sourcePath)
  const mapping = stored !== null ? toRendererMapping(stored) : null
  const savedSheet = stored?.sheet ?? null
  const file = resolveSourceFile(sourcePath, stored)
  if (file === null)
    return {
      fileName: mapping?.fileName ?? null,
      sheets: [],
      sheet: savedSheet,
      columns: [],
      rows: [],
      mapping,
    }
  let data: Buffer
  try {
    data = await readSourceBytes(file)
  } catch (error) {
    if (isMissingFile(error))
      return {
        fileName: file.name,
        sheets: [],
        sheet: savedSheet,
        columns: [],
        rows: [],
        mapping,
      }
    throw error
  }
  let sheets: string[] = []
  if (extname(file.name).toLowerCase() === '.xlsx') {
    try {
      sheets = readXlsxSheetNames(data, MAX_WORKBOOK_BYTES)
    } catch (error) {
      // A corrupt workbook is an invalid workbook, never an internal error.
      throw asDeltaError(error, file.name)
    }
  }
  // A renamed tab must be recoverable in Settings. Only the default
  // preview may fall back; an explicit tab request, a live delta and the
  // saved mapping remain strict until the owner confirms a replacement.
  const wanted = sheet ?? (savedSheet && sheets.includes(savedSheet) ? savedSheet : undefined)
  requireWorkbookActive(db, epoch)
  if (wanted !== undefined && sheets.length > 0 && !sheets.includes(wanted))
    throw new WorkbookDeltaError('mapping_invalid', `No sheet named "${wanted}" in the workbook.`)
  const read = parseGridDetailed(file.name, data, wanted)
  const readSheet = wanted ?? sheets[0] ?? null
  return previewOf(file.name, sheets, readSheet, read.grid, mapping, read.formattingUnreadable)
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
  const epoch = workbookReadEpoch(db)
  if (workbookIsPaused(epoch)) return { ok: false, reason: WORKBOOK_PAUSED_MESSAGE }
  if (dataSourcePath === null) return { ok: false, reason: 'No data source is set.' }
  const sourcePath = resolve(dataSourcePath)
  // The renderer sends the file name only. Main accepts exactly two sources
  // for it: the file the picker already chose for this folder (same
  // basename), or one of the accepted fallback names in the folder. A
  // renderer-named arbitrary basename is refused before any read: the
  // renderer never decides which file main opens.
  const previous = safeMapping(db, sourcePath)
  const wantedName = basename(mapping.fileName)
  let filePath: string
  if (previous !== null && basename(previous.filePath) === wantedName) {
    filePath = previous.filePath
  } else if ((WORKBOOK_FILE_NAMES as readonly string[]).includes(wantedName)) {
    filePath = join(sourcePath, wantedName)
  } else {
    return {
      ok: false,
      reason: `No workbook file named "${wantedName}" is chosen. Choose the file first.`,
    }
  }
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
  if (workbookReadEpoch(db) !== epoch) return { ok: false, reason: SOURCE_CHANGED_MESSAGE }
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

/**
 * Forgets the saved sales mapping for a folder and clears its snapshots, so
 * the next read is the legacy four-column read starting from no baseline.
 * The file the user picked stays on disk; only the mapping is forgotten.
 */
export const clearSavedWorkbookMapping = ({
  db,
  dataSourcePath,
}: {
  db: WorkbookDatabase & SettingsDatabase
  dataSourcePath: string
}): void => {
  const sourcePath = resolve(dataSourcePath)
  db.orm.transaction((orm) => {
    clearWorkbookMapping({ orm }, sourcePath)
    clearSnapshots({ orm }, sourcePath)
  })
}
