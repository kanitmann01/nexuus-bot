import type { DataSourceCheck } from '../../shared/ipc-contract'
import type { SettingsDatabase } from '../database/settings-repository'
import { inspectWorkbook, readWorkbookRows, WorkbookDeltaError } from './workbook-delta-service'

const checkFor = (error: WorkbookDeltaError): DataSourceCheck => {
  switch (error.code) {
    case 'file_missing':
      return { status: 'missing' }
    case 'file_too_large':
      return { status: 'invalid', reason: 'oversized' }
    case 'worker_failed':
      return { status: 'invalid', reason: 'unreadable' }
    case 'mapping_invalid':
    case 'invalid_csv':
      return { status: 'invalid', reason: 'malformed' }
    default:
      // A folder read cannot report no_data_source; anything unexpected is unreadable.
      return { status: 'invalid', reason: 'unreadable' }
  }
}

/**
 * Inspects a folder for a workbook the desk could actually read. It reuses the
 * workbook reader and its header rules, so a file that would fail on the Desk
 * is reported here, and it never writes to the folder.
 */
export const checkWorkbookFolder = async (
  folder: string,
  db?: SettingsDatabase,
): Promise<DataSourceCheck> => {
  try {
    if (db) await inspectWorkbook(db, folder)
    else await readWorkbookRows(folder)
    return { status: 'found' }
  } catch (error) {
    return error instanceof WorkbookDeltaError
      ? checkFor(error)
      : { status: 'invalid', reason: 'unreadable' }
  }
}
