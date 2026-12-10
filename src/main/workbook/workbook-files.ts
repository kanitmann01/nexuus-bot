import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Maximum workbook file size in bytes, CSV or XLSX; symlinks are followed to their target. */
export const MAX_WORKBOOK_BYTES = 20 * 1024 * 1024

/** The CSV-only name, kept while existing tests still import it. */
export const MAX_WORKBOOK_CSV_BYTES = MAX_WORKBOOK_BYTES

/** Accepted workbook files, in precedence order when a folder holds more than one. */
export const WORKBOOK_FILE_NAMES = ['workbook.csv', 'workbook.xlsx'] as const

/**
 * The workbook file a folder reads: the first accepted name that exists, or
 * the CSV name when none does (the path the brief names as expected).
 */
export const workbookPath = (dataSourcePath: string): string => {
  for (const name of WORKBOOK_FILE_NAMES) {
    const path = join(dataSourcePath, name)
    if (existsSync(path)) return path
  }
  return join(dataSourcePath, WORKBOOK_FILE_NAMES[0])
}
