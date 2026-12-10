import type { WorkbookRow } from '../../shared/workbook'
import { parseWorkbookCsv, WorkbookParseError } from './csv-workbook'
import type { WorkbookParseErrorCode } from './workbook-row'

/** What the main thread sends the CSV worker: the file text, its real size, and the ceiling. */
export interface CsvWorkerData {
  readonly text: string
  /** The file's byte length before decoding: invalid UTF-8 can inflate the decoded string. */
  readonly byteLength: number
  readonly maxBytes: number
}

/**
 * One message the CSV worker posts. Rows travel in batches so no single structured clone
 * can block the main thread for long; the final `done` says the list is complete.
 */
export type CsvWorkerMessage =
  | { readonly ok: true; readonly rows: WorkbookRow[] }
  | { readonly ok: true; readonly done: true }
  | {
      readonly ok: false
      readonly code: WorkbookParseErrorCode
      readonly record?: number
    }

/** Bounds one cloned batch; the whole 20 MiB file is about 98k rows. */
export const CSV_WORKER_BATCH_SIZE = 1000

/** Sent back after each batch so the worker keeps at most one batch in flight. */
export interface CsvWorkerAck {
  readonly ack: true
}

/**
 * The CSV worker's whole job, kept free of worker_threads so it can be exercised in-process.
 * The ceiling is checked again here: the file could have grown between the main thread's
 * `stat` and its read, and a direct caller may have no ceiling check at all.
 */
export function* csvWorkerMessages({
  text,
  byteLength,
  maxBytes,
}: CsvWorkerData): Generator<CsvWorkerMessage> {
  if (byteLength > maxBytes) {
    yield { ok: false, code: 'file_too_large' }
    return
  }
  let rows: WorkbookRow[]
  try {
    rows = parseWorkbookCsv(text)
  } catch (error) {
    if (!(error instanceof WorkbookParseError)) {
      yield { ok: false, code: 'worker_failed' }
      return
    }
    yield error.record === undefined
      ? { ok: false, code: error.code }
      : { ok: false, code: error.code, record: error.record }
    return
  }
  for (let start = 0; start < rows.length; start += CSV_WORKER_BATCH_SIZE) {
    yield { ok: true, rows: rows.slice(start, start + CSV_WORKER_BATCH_SIZE) }
  }
  yield { ok: true, done: true }
}
