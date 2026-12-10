import { parse } from 'csv-parse/sync'
import type { WorkbookRow } from '../../shared/workbook'
import { parseWorkbookRow, WORKBOOK_HEADER, WorkbookParseError } from './workbook-row'

export { WorkbookParseError, type WorkbookParseErrorCode } from './workbook-row'

/** A record with no non-whitespace cell is a blank row, not a data row (v0.1.2 skipped these). */
const isBlankRecord = (record: string[]): boolean => record.every((field) => field.trim() === '')

/** Parses small local CSV files synchronously; quoted fields and newlines use csv-parse. */
export const parseWorkbookCsv = (text: string): WorkbookRow[] => {
  let records: string[][]
  try {
    records = parse(text, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
    }) as string[][]
  } catch {
    throw new WorkbookParseError('malformed_csv')
  }
  const rows = records.filter((record) => !isBlankRecord(record))
  const header = rows[0]
  if (
    !header ||
    header.length !== WORKBOOK_HEADER.length ||
    WORKBOOK_HEADER.some((field, i) => header[i] !== field)
  ) {
    throw new WorkbookParseError('bad_header')
  }
  const ids = new Set<string>()
  return rows.slice(1).map((record, i) => parseWorkbookRow(record, ids, i + 2))
}
