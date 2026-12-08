import { parse } from 'csv-parse/sync'
import { type WorkbookRow, workbookRowSchema } from '../../shared/workbook'

export type WorkbookParseErrorCode =
  | 'bad_header'
  | 'duplicate_id'
  | 'empty_id'
  | 'bad_amount'
  | 'bad_timestamp'
  | 'malformed_csv'

export class WorkbookParseError extends Error {
  constructor(readonly code: WorkbookParseErrorCode) {
    super(`Invalid workbook: ${code}`)
    this.name = 'WorkbookParseError'
  }
}

const HEADER = ['id', 'text', 'amount_cents', 'updated_at']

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
  const header = records[0]
  if (
    !header ||
    header.length !== HEADER.length ||
    HEADER.some((field, i) => header[i] !== field)
  ) {
    throw new WorkbookParseError('bad_header')
  }
  const ids = new Set<string>()
  return records.slice(1).map((record) => {
    if (record.length !== 4) throw new WorkbookParseError('malformed_csv')
    const [id = '', value = '', amountCents = '', updatedAt = ''] = record
    if (!id) throw new WorkbookParseError('empty_id')
    if (ids.has(id)) throw new WorkbookParseError('duplicate_id')
    ids.add(id)
    if (!/^-?\d+$/.test(amountCents)) throw new WorkbookParseError('bad_amount')
    const result = workbookRowSchema.safeParse({ id, text: value, amountCents, updatedAt })
    if (!result.success) throw new WorkbookParseError('bad_timestamp')
    return result.data
  })
}
