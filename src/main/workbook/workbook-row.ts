import { type WorkbookRow, workbookRowSchema } from '../../shared/workbook'

/** The columns a workbook must carry, in the order the CSV reader requires. */
export const WORKBOOK_HEADER = ['id', 'text', 'amount_cents', 'updated_at'] as const

export type WorkbookParseErrorCode =
  | 'bad_header'
  | 'duplicate_id'
  | 'empty_id'
  | 'bad_amount'
  | 'bad_timestamp'
  | 'malformed_csv'
  | 'malformed_xlsx'
  // The decoded (inflated) workbook would exceed the read budget.
  | 'file_too_large'

/** A workbook the reader refused, with a stable code and a message naming the record. */
export class WorkbookParseError extends Error {
  constructor(
    readonly code: WorkbookParseErrorCode,
    readonly record?: number,
  ) {
    super(`Invalid workbook: ${code}${record === undefined ? '' : ` in record ${record}`}`)
    this.name = 'WorkbookParseError'
  }
}

/**
 * Validates one record against the workbook contract. Money stays a decimal
 * integer string and is never converted to a Number. `structural` names the
 * format-specific code for a record whose field count is wrong.
 */
export const parseWorkbookRow = (
  record: string[],
  ids: Set<string>,
  recordNumber: number,
  structural: 'malformed_csv' | 'malformed_xlsx' = 'malformed_csv',
): WorkbookRow => {
  if (record.length !== WORKBOOK_HEADER.length) {
    throw new WorkbookParseError(structural, recordNumber)
  }
  const [id = '', text = '', amountCents = '', updatedAt = ''] = record
  if (!id) throw new WorkbookParseError('empty_id', recordNumber)
  if (ids.has(id)) throw new WorkbookParseError('duplicate_id', recordNumber)
  ids.add(id)
  if (!/^-?\d+$/.test(amountCents)) throw new WorkbookParseError('bad_amount', recordNumber)
  const result = workbookRowSchema.safeParse({ id, text, amountCents, updatedAt })
  if (!result.success) throw new WorkbookParseError('bad_timestamp', recordNumber)
  return result.data
}
