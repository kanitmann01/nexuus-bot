import { type WorkbookRow, workbookRowSchema } from '../../shared/workbook'

/** The columns a workbook must carry, in the order the CSV reader requires. */
export const WORKBOOK_HEADER = ['id', 'text', 'amount_cents', 'updated_at'] as const

/** Every code a refused workbook can carry; the worker boundary validates against this list. */
export const WORKBOOK_PARSE_ERROR_CODES = [
  'bad_header',
  'duplicate_id',
  'empty_id',
  'bad_amount',
  'bad_timestamp',
  'malformed_csv',
  'malformed_xlsx',
  // The decoded (inflated) workbook would exceed the read budget.
  'file_too_large',
  // The parse worker crashed, or sent something that is not a worker response.
  'worker_failed',
  // The parse worker did not answer within the timeout.
  'worker_timeout',
] as const

export type WorkbookParseErrorCode = (typeof WORKBOOK_PARSE_ERROR_CODES)[number]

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
  // Digit-capped here (128, matching the row schema) so an over-cap amount
  // refuses as bad_amount, not as a misleading timestamp failure.
  if (!/^-?\d{1,128}$/.test(amountCents)) throw new WorkbookParseError('bad_amount', recordNumber)
  const result = workbookRowSchema.safeParse({ id, text, amountCents, updatedAt })
  if (!result.success) throw new WorkbookParseError('bad_timestamp', recordNumber)
  return result.data
}
