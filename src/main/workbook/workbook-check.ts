import type { DataSourceCheck } from '../../shared/ipc-contract'
import {
  readWorkbookRows,
  WorkbookDeltaError,
  type WorkbookDeltaErrorCode,
} from './workbook-delta-service'

/** How each workbook-reader refusal reads on Arrival. */
const CHECK_BY_CODE: Record<WorkbookDeltaErrorCode, DataSourceCheck> = {
  no_data_source: { status: 'missing' },
  file_missing: { status: 'missing' },
  file_too_large: { status: 'invalid', reason: 'oversized' },
  worker_failed: { status: 'invalid', reason: 'unreadable' },
  invalid_csv: { status: 'invalid', reason: 'malformed' },
}

/**
 * Inspects a folder for a workbook the desk could actually read. It reuses the
 * workbook reader and its header rules, so a file that would fail on the Desk
 * is reported here, and it never writes to the folder.
 */
export const checkWorkbookFolder = async (folder: string): Promise<DataSourceCheck> => {
  try {
    await readWorkbookRows(folder)
    return { status: 'found' }
  } catch (error) {
    return error instanceof WorkbookDeltaError
      ? CHECK_BY_CODE[error.code]
      : { status: 'invalid', reason: 'unreadable' }
  }
}
