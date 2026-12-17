import { basename } from 'node:path'
import type { MappedRow, WorkbookRow } from '../../shared/workbook'
import type { SettingsDatabase } from '../database/settings-repository'
import { workbookIsPaused, workbookReadEpoch } from './workbook-delta-service'
import { workbookPath } from './workbook-files'
import { getWorkbookMapping } from './workbook-mapping'

/**
 * The display name of the workbook a folder reads: the mapped file's name
 * when one is chosen, else the fallback workbook file's name. A name only;
 * the path never reaches a prompt or a view.
 */
export const workbookSourceName = (db: SettingsDatabase, folder: string): string => {
  try {
    if (workbookIsPaused(workbookReadEpoch(db))) return 'workbook'
    const mapping = getWorkbookMapping(db, folder)
    // Only a completed mapping names the source; a picked-but-unmapped file
    // is not yet the workbook the desk reads.
    if (mapping !== null && mapping.columns !== null) return basename(mapping.filePath)
  } catch {
    // An unreadable mapping store falls back to the accepted workbook name.
  }
  return basename(workbookPath(folder))
}

/**
 * One mapped sales row as five display values in role order, for the brief,
 * the Work view, ask context and store reads. Display text only: the
 * canonical money text never reaches a prompt or a view as a float.
 */
export const mappedRowLine = (row: MappedRow): string =>
  [row.deal.display, row.region.display, row.stage.display, row.amount.display, row.close.display]
    .map((value) => value.trim())
    .filter((value) => value !== '')
    .join(' | ')

/** Formats decimal integer cents without converting them to a Number. */
export const moneyFromCents = (cents: string): string => {
  if (!/^-?\d+$/.test(cents)) return cents
  const negative = cents.startsWith('-') && /[1-9]/.test(cents)
  const digits = cents.replace(/^-/, '').replace(/^0+(?=\d)/, '')
  const padded = digits.padStart(3, '0')
  const whole = padded.slice(0, -2)
  const fraction = padded.slice(-2)
  return `${negative ? '-' : ''}$${whole}.${fraction}`
}

export const legacyRowLine = (row: WorkbookRow, note?: string): string =>
  note
    ? `${row.id} | ${note} | ${row.text} | ${moneyFromCents(row.amountCents)}`
    : `${row.id} | ${row.text} | ${moneyFromCents(row.amountCents)}`
