import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Snapshot, WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import {
  listSnapshots,
  pruneSnapshots,
  saveSnapshotIfChanged,
  type WorkbookDatabase,
} from '../database/workbook-snapshot-repository'
import { parseCsvOffThread } from './csv-parse-worker'
import { WorkbookParseError } from './csv-workbook'
import { computeDelta, selectBaseline } from './delta'
import { MAX_WORKBOOK_BYTES, WORKBOOK_FILE_NAMES } from './workbook-files'
import { parseWorkbookXlsx } from './xlsx-workbook'

export { MAX_WORKBOOK_BYTES, MAX_WORKBOOK_CSV_BYTES } from './workbook-files'

/** How each accepted workbook file is parsed. */
const PARSERS: Record<
  (typeof WORKBOOK_FILE_NAMES)[number],
  (data: Buffer) => WorkbookRow[] | Promise<WorkbookRow[]>
> = {
  // The CSV parse and its row validation run in a worker; the XLSX reader stays in-process.
  'workbook.csv': (data) =>
    parseCsvOffThread(data.toString('utf8'), {
      maxBytes: MAX_WORKBOOK_BYTES,
      byteLength: data.byteLength,
    }),
  'workbook.xlsx': (data) => parseWorkbookXlsx(data, MAX_WORKBOOK_BYTES),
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
export class WorkbookDeltaError extends Error {
  constructor(
    readonly code: WorkbookDeltaErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkbookDeltaError'
  }
}

/**
 * Reads and validates the first accepted workbook in `dataSourcePath`, in the
 * same precedence order and with the same error codes as the desk brief. It
 * only reads: no snapshot is captured, so an inspection cannot advance a
 * baseline or touch the user's file.
 */
export const readWorkbookRows = async (dataSourcePath: string): Promise<WorkbookRow[]> => {
  const sourcePath = resolve(dataSourcePath)
  let rows: WorkbookRow[] | null = null
  for (const name of WORKBOOK_FILE_NAMES) {
    const path = join(sourcePath, name)
    try {
      if (statSync(path).size > MAX_WORKBOOK_BYTES)
        throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
      const data = await readFile(path)
      try {
        rows = await PARSERS[name](data)
      } catch (error) {
        if (error instanceof WorkbookParseError) {
          if (error.code === 'file_too_large')
            throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
          if (error.code === 'worker_failed' || error.code === 'worker_timeout')
            throw new WorkbookDeltaError(
              'worker_failed',
              `The workbook worker did not finish (${error.code}).`,
            )
          throw new WorkbookDeltaError('invalid_csv', `Workbook ${name} is invalid.`)
        }
        throw error
      }
      break
    } catch (error) {
      if (error instanceof WorkbookDeltaError) throw error
      if (isMissingFile(error)) continue
      throw error
    }
  }
  if (rows === null) throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
  return rows
}

/**
 * Reads the local workbook asynchronously; snapshots live only in the app DB.
 * `readOnly` skips capture and retention, so a reader that is not the desk brief (the ask path)
 * cannot advance the baseline the brief is supposed to show.
 */
export const readWorkbookDelta = async ({
  db,
  dataSourcePath,
  now,
  readOnly = false,
}: {
  db: WorkbookDatabase
  dataSourcePath: string | null
  now: number
  readOnly?: boolean
}): Promise<WorkbookDeltaResult> => {
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  const sourcePath = resolve(dataSourcePath)
  const rows = await readWorkbookRows(sourcePath)
  const result = (snapshots: Snapshot[], first = snapshots.length === 0): WorkbookDeltaResult => {
    if (first)
      return {
        status: 'no-baseline',
        baselineCapturedAt: null,
        windowCovered: false,
        delta: { added: [], removed: [], changed: [] },
      }
    const { snapshot, windowCovered } = selectBaseline(snapshots, now)
    if (!snapshot) throw new Error('Workbook baseline missing')
    return {
      status: 'ok',
      baselineCapturedAt: snapshot.capturedAt,
      windowCovered,
      delta: computeDelta(snapshot.rows, rows),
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
