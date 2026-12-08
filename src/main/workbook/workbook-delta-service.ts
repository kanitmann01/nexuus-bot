import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import {
  listSnapshots,
  pruneSnapshots,
  saveSnapshotIfChanged,
  type WorkbookDatabase,
} from '../database/workbook-snapshot-repository'
import { parseWorkbookCsv, WorkbookParseError } from './csv-workbook'
import { computeDelta, selectBaseline } from './delta'

/** Maximum workbook.csv size in bytes; symlinks are followed to their target. */
export const MAX_WORKBOOK_CSV_BYTES = 20 * 1024 * 1024

export type WorkbookDeltaErrorCode =
  | 'no_data_source'
  | 'file_missing'
  | 'invalid_csv'
  | 'file_too_large'
export class WorkbookDeltaError extends Error {
  constructor(
    readonly code: WorkbookDeltaErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkbookDeltaError'
  }
}

/** Reads the local workbook asynchronously; snapshots live only in the app DB. */
export const readWorkbookDelta = async ({
  db,
  dataSourcePath,
  now,
}: {
  db: WorkbookDatabase
  dataSourcePath: string | null
  now: number
}): Promise<WorkbookDeltaResult> => {
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  let content: string
  try {
    const path = join(dataSourcePath, 'workbook.csv')
    if ((await stat(path)).size > MAX_WORKBOOK_CSV_BYTES)
      throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
    content = await readFile(path, 'utf8')
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR')
    ) {
      throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
    }
    throw error
  }
  let rows: WorkbookRow[]
  try {
    rows = parseWorkbookCsv(content)
  } catch (error) {
    if (error instanceof WorkbookParseError)
      throw new WorkbookDeltaError('invalid_csv', 'Workbook CSV is invalid.')
    throw error
  }
  // Capture and retention must succeed or roll back together.
  return db.orm.transaction((orm) => {
    const transaction = { orm }
    const stored = listSnapshots(transaction)
    const first = stored.length === 0
    const saved = saveSnapshotIfChanged(transaction, now, rows, stored)
    const snapshots = saved ? [...stored, { capturedAt: now, rows }] : stored
    pruneSnapshots(transaction, now, snapshots)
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
  })
}
