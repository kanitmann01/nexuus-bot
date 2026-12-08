import { readFileSync } from 'node:fs'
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

export type WorkbookDeltaErrorCode = 'no_data_source' | 'file_missing' | 'invalid_csv'
export class WorkbookDeltaError extends Error {
  constructor(
    readonly code: WorkbookDeltaErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkbookDeltaError'
  }
}

/** Reads the small local sample synchronously; snapshots live only in the app DB. */
export const readWorkbookDelta = ({
  db,
  dataSourcePath,
  now,
}: {
  db: WorkbookDatabase
  dataSourcePath: string | null
  now: number
}): WorkbookDeltaResult => {
  if (dataSourcePath === null)
    throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
  let content: string
  try {
    content = readFileSync(join(dataSourcePath, 'workbook.csv'), 'utf8')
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
    const first = listSnapshots(transaction).length === 0
    saveSnapshotIfChanged(transaction, now, rows)
    pruneSnapshots(transaction, now)
    if (first)
      return {
        status: 'no-baseline',
        baselineCapturedAt: null,
        windowCovered: false,
        delta: { added: [], removed: [], changed: [] },
      }
    const { snapshot, windowCovered } = selectBaseline(listSnapshots(transaction), now)
    if (!snapshot) throw new Error('Workbook baseline missing')
    return {
      status: 'ok',
      baselineCapturedAt: snapshot.capturedAt,
      windowCovered,
      delta: computeDelta(snapshot.rows, rows),
    }
  })
}
