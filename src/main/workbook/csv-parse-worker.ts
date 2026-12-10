import type { WorkbookRow } from '../../shared/workbook'
import type { CsvWorkerAck, CsvWorkerData, CsvWorkerMessage } from './csv-worker-handler'
import { createCsvWorker } from './csv-worker-host'
import { MAX_WORKBOOK_BYTES } from './workbook-files'
import {
  WORKBOOK_PARSE_ERROR_CODES,
  WorkbookParseError,
  type WorkbookParseErrorCode,
} from './workbook-row'

/** The subset of a worker_threads Worker this client uses; a test can stand in for it. */
export interface CsvWorkerLike {
  postMessage(value: CsvWorkerAck): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'error' | 'messageerror', listener: (error: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  removeAllListeners?(): unknown
  terminate(): unknown
}

export type CsvWorkerFactory = (data: CsvWorkerData) => CsvWorkerLike

/** Generous for a ceiling-sized file (a 200 MB file parses in about 28 s today). */
export const DEFAULT_CSV_WORKER_TIMEOUT_MS = 30_000

const KNOWN_CODES: ReadonlySet<string> = new Set(WORKBOOK_PARSE_ERROR_CODES)

/** Validates the worker envelope, not every row: rows were already validated in the worker. */
const parseMessage = (message: unknown): CsvWorkerMessage | null => {
  if (typeof message !== 'object' || message === null) return null
  const response = message as Record<string, unknown>
  if (response.ok === true) {
    if (response.done === true) return { ok: true, done: true }
    return Array.isArray(response.rows) ? { ok: true, rows: response.rows as WorkbookRow[] } : null
  }
  if (response.ok !== false || typeof response.code !== 'string') return null
  if (!KNOWN_CODES.has(response.code)) return null
  return typeof response.record === 'number'
    ? { ok: false, code: response.code as WorkbookParseErrorCode, record: response.record }
    : { ok: false, code: response.code as WorkbookParseErrorCode }
}

export interface ParseCsvOptions {
  readonly createWorker?: CsvWorkerFactory
  readonly maxBytes?: number
  readonly byteLength?: number
  readonly timeoutMs?: number
}

/**
 * Parses and validates a CSV in a worker thread, so the Electron main thread only pays
 * for the clone of the text out and the rows back. Every failure rejects with a typed
 * WorkbookParseError: a crash, a bad envelope or a timeout can never leave the caller hung.
 */
export const parseCsvOffThread = (
  text: string,
  {
    createWorker = createCsvWorker,
    maxBytes = MAX_WORKBOOK_BYTES,
    byteLength = Buffer.byteLength(text, 'utf8'),
    timeoutMs = DEFAULT_CSV_WORKER_TIMEOUT_MS,
  }: ParseCsvOptions = {},
): Promise<WorkbookRow[]> =>
  new Promise<WorkbookRow[]>((resolve, reject) => {
    let worker: CsvWorkerLike
    try {
      worker = createWorker({ text, byteLength, maxBytes })
    } catch {
      reject(new WorkbookParseError('worker_failed'))
      return
    }
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (settle: () => void): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      worker.removeAllListeners?.()
      // terminate() is asynchronous: without a listener a late Worker error event would
      // be unhandled and take the main process down. Keep no-ops until the thread exits.
      worker.on('error', () => {})
      worker.on('messageerror', () => {})
      void worker.terminate()
      settle()
    }
    timer = setTimeout(
      () => finish(() => reject(new WorkbookParseError('worker_timeout'))),
      timeoutMs,
    )
    const rows: WorkbookRow[] = []
    worker.on('message', (message) => {
      const parsed = parseMessage(message)
      if (parsed === null) return finish(() => reject(new WorkbookParseError('worker_failed')))
      if (!parsed.ok) {
        return finish(() =>
          reject(
            parsed.record === undefined
              ? new WorkbookParseError(parsed.code)
              : new WorkbookParseError(parsed.code, parsed.record),
          ),
        )
      }
      if ('done' in parsed) return finish(() => resolve(rows))
      rows.push(...parsed.rows)
      worker.postMessage({ ack: true })
    })
    worker.on('error', () => finish(() => reject(new WorkbookParseError('worker_failed'))))
    worker.on('messageerror', () => finish(() => reject(new WorkbookParseError('worker_failed'))))
    // A message is delivered before exit; an exit without one means the worker died silently.
    worker.on('exit', () => finish(() => reject(new WorkbookParseError('worker_failed'))))
  })
