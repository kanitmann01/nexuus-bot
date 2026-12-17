import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import type { WorkbookPickFileData, WorkbookPreviewData } from '../../shared/ipc-contract'
import type { WorkbookMapping } from '../../shared/workbook'
import type { DatabaseHandle } from '../database/database'
import { isSampleDataSource } from '../sample-desk'
import {
  chooseWorkbookFile,
  clearSavedWorkbookMapping,
  MAX_WORKBOOK_BYTES,
  previewWorkbook,
  requireWorkbookActive,
  saveWorkbookMapping,
  WorkbookDeltaError,
} from './workbook-delta-service'

const SAMPLE_REFUSAL =
  'The sample desk uses its own workbook. Go to Desk and choose Clear samples before mapping a real workbook.'

import { parseCsvGrid } from './workbook-mapping'
import { WorkbookParseError } from './workbook-row'
import { readXlsxGrid } from './xlsx-workbook'

/** What the mapping card can ask main to do about the sales workbook. */
export interface WorkbookConnectApi {
  /** Opens the file dialog. `changed` is false for a cancelled dialog. */
  pickFile: () => Promise<WorkbookPickFileData>
  /** The bounded preview for one sheet (or the saved sheet), never a snapshot. */
  preview: (sheet?: string | undefined) => Promise<WorkbookPreviewData>
  /** Validates and saves a mapping, or returns the plain refusal reason. */
  setMapping: (mapping: WorkbookMapping) => Promise<{ ok: true } | { ok: false; reason: string }>
  /** Forgets the saved mapping and its snapshots, back to the legacy workbook. */
  clearMapping: () => Promise<WorkbookPreviewData>
}

const ACCEPTED_SUFFIXES = new Set(['.xlsx', '.csv'])

/** Proves a picked file parses as a workbook grid before anything is stored. */
const validatePickedFile = async (path: string): Promise<void> => {
  const name = basename(path)
  if (!ACCEPTED_SUFFIXES.has(extname(name).toLowerCase()))
    throw new WorkbookDeltaError(
      'mapping_invalid',
      'The chosen file is not a .xlsx or .csv workbook.',
    )
  let data: Buffer
  try {
    if (statSync(path).size > MAX_WORKBOOK_BYTES)
      throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
    data = await readFile(path)
  } catch (error) {
    if (error instanceof WorkbookDeltaError) throw error
    throw new WorkbookDeltaError('file_missing', 'Workbook file not found.')
  }
  try {
    if (extname(name).toLowerCase() === '.csv') parseCsvGrid(data.toString('utf8'))
    else readXlsxGrid(data, undefined, MAX_WORKBOOK_BYTES)
  } catch (error) {
    if (error instanceof WorkbookParseError && error.code === 'file_too_large')
      throw new WorkbookDeltaError('file_too_large', 'Workbook file is too large.')
    if (error instanceof WorkbookParseError)
      throw new WorkbookDeltaError('invalid_csv', 'The chosen file is not a readable workbook.')
    throw error
  }
}

/**
 * The workbook mapping connection: main owns the dialog and the chosen file's
 * path, and the renderer only ever receives the file name. A picked file is
 * parsed before its path is stored, so a file that is not a workbook persists
 * nothing; a cancelled dialog writes nothing at all. Choosing a different file
 * or saving a different mapping clears the folder snapshots inside the
 * service, so no baseline crosses a mapping change.
 */
export const createWorkbookConnectApi = ({
  database,
  dataSourcePath,
  pickFile,
  now = Date.now,
}: {
  database: DatabaseHandle
  /** Read at call time, so a folder change is seen by the next call. */
  dataSourcePath: () => string | null
  pickFile: () => Promise<string | null>
  now?: () => number
}): WorkbookConnectApi => {
  const toPreviewData = async (sheet?: string | undefined): Promise<WorkbookPreviewData> => {
    const preview = await previewWorkbook({
      db: database,
      dataSourcePath: dataSourcePath(),
      sheet,
    })
    return {
      fileName: preview.fileName,
      sheets: preview.sheets,
      sheet: preview.sheet,
      columns: preview.columns,
      ...(preview.mappingColumns ? { mappingColumns: preview.mappingColumns } : {}),
      rows: preview.rows,
      mapping: preview.mapping,
      ...(preview.formattingUnreadable ? { formattingUnreadable: true } : {}),
    }
  }
  const refuseSample = (): boolean => {
    const folder = dataSourcePath()
    return folder !== null && isSampleDataSource(database, folder)
  }
  return {
    pickFile: async () => {
      const epoch = requireWorkbookActive(database)
      // Do not ask for a real workbook the sample cannot use. Check once
      // more below because the active folder can change during a dialog.
      if (refuseSample()) throw new WorkbookDeltaError('mapping_invalid', SAMPLE_REFUSAL)
      const picked = await pickFile()
      // A cancel changes nothing and reads nothing.
      if (picked === null) return { changed: false }
      const folder = dataSourcePath()
      if (folder === null) throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
      if (isSampleDataSource(database, folder))
        throw new WorkbookDeltaError('mapping_invalid', SAMPLE_REFUSAL)
      const path = resolve(picked)
      requireWorkbookActive(database, epoch)
      await validatePickedFile(path)
      requireWorkbookActive(database, epoch)
      chooseWorkbookFile({ db: database, dataSourcePath: folder, filePath: path, now: now() })
      return { changed: true, preview: await toPreviewData() }
    },
    preview: (sheet) => toPreviewData(sheet),
    setMapping: async (mapping) => {
      if (refuseSample()) return { ok: false, reason: SAMPLE_REFUSAL }
      return saveWorkbookMapping({
        db: database,
        dataSourcePath: dataSourcePath(),
        mapping,
        now: now(),
      })
    },
    clearMapping: async () => {
      requireWorkbookActive(database)
      const folder = dataSourcePath()
      if (folder === null) throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
      if (isSampleDataSource(database, folder))
        throw new WorkbookDeltaError('mapping_invalid', SAMPLE_REFUSAL)
      clearSavedWorkbookMapping({ db: database, dataSourcePath: folder })
      return toPreviewData()
    },
  }
}
