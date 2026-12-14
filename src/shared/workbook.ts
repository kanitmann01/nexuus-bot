import { z } from 'zod'

/**
 * Money is a decimal integer string; it is never converted to a Number.
 * The digit cap (128 digits, the same bound as the mapped decimal cap)
 * keeps every BigInt conversion bounded: an over-cap legacy amount refuses
 * at parse instead of expanding without limit.
 */
export const workbookRowSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  amountCents: z.string().regex(/^-?\d{1,128}$/),
  updatedAt: z.iso.datetime(),
})
export type WorkbookRow = z.infer<typeof workbookRowSchema>

/**
 * The shape of a legacy row AS STORED in a snapshot, which is deliberately
 * looser than the intake schema above: snapshots written before the
 * 128-digit cap may carry longer amount strings, and reading history must
 * not fail on them. Intake (the CSV/XLSX parse path) stays capped at 128;
 * display conversion guards separately (the brief shows canonical text for
 * over-cap amounts instead of expanding them).
 */
export const storedWorkbookRowSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  amountCents: z.string().regex(/^-?\d+$/),
  updatedAt: z.iso.datetime(),
})
export type StoredWorkbookRow = z.infer<typeof storedWorkbookRowSchema>

/**
 * One cell of a mapped sales row. `display` is what the user sees in the
 * workbook (a percent cell reads 45%, a date cell reads as an ISO date) and
 * is what the delta compares. `canonical` is the stored value kept for later
 * arithmetic: for money it is the exact numeric text the workbook stores,
 * never converted to a Number.
 */
export const mappedCellSchema = z.strictObject({
  display: z.string(),
  canonical: z.string(),
})
export type MappedCell = z.infer<typeof mappedCellSchema>

/** The five roles a saved sales mapping names, in fixed positional order. */
export const WORKBOOK_ROLES = ['deal', 'region', 'stage', 'amount', 'close'] as const
export type WorkbookRole = (typeof WORKBOOK_ROLES)[number]

/**
 * The column header each role is mapped to, by header name. Names are capped
 * at 255 characters: generous for a real header, and a mapping that arrives
 * over the bridge with longer names is rejected before any file is read.
 */
export const workbookRoleColumnsSchema = z.strictObject({
  deal: z.string().min(1).max(255),
  region: z.string().min(1).max(255),
  stage: z.string().min(1).max(255),
  amount: z.string().min(1).max(255),
  close: z.string().min(1).max(255),
})
export type WorkbookRoleColumns = z.infer<typeof workbookRoleColumnsSchema>

/**
 * A saved sales mapping for one data source folder: the chosen file (name
 * only, never a full path), the sheet, and the five role columns. The sheet
 * and columns are null until the user finishes mapping.
 */
export const workbookMappingSchema = z.strictObject({
  fileName: z.string().min(1).max(255),
  sheet: z.string().min(1).max(255).nullable(),
  columns: workbookRoleColumnsSchema.nullable(),
})
export type WorkbookMapping = z.infer<typeof workbookMappingSchema>

/** One mapped sales row: the five mapped values, display plus canonical each. */
export const mappedRowSchema = z.strictObject({
  deal: mappedCellSchema,
  region: mappedCellSchema,
  stage: mappedCellSchema,
  amount: mappedCellSchema,
  close: mappedCellSchema,
})
export type MappedRow = z.infer<typeof mappedRowSchema>

/**
 * A row in a stored snapshot. Legacy four-column rows and mapped sales rows
 * share the snapshot table; the shapes never overlap, so a stored row parses
 * as exactly one of them and old snapshots upgrade by being read as legacy.
 */
export const snapshotRowSchema = z.union([storedWorkbookRowSchema, mappedRowSchema])
export type SnapshotRow = z.infer<typeof snapshotRowSchema>

export const isMappedRow = (row: SnapshotRow): row is MappedRow =>
  'deal' in row && typeof row.deal === 'object' && row.deal !== null && 'display' in row.deal

export const snapshotSchema = z.object({
  capturedAt: z.number().int().safe(),
  rows: z.array(snapshotRowSchema),
})
export type Snapshot = z.infer<typeof snapshotSchema>

export const rowChangeSchema = z.object({ before: workbookRowSchema, after: workbookRowSchema })
export type RowChange = z.infer<typeof rowChangeSchema>

export const workbookDeltaSchema = z.object({
  added: z.array(workbookRowSchema),
  removed: z.array(workbookRowSchema),
  changed: z.array(rowChangeSchema),
})
export type WorkbookDelta = z.infer<typeof workbookDeltaSchema>

export const legacyWorkbookDeltaResultSchema = z.object({
  status: z.enum(['no-baseline', 'ok']),
  baselineCapturedAt: z.number().int().safe().nullable(),
  windowCovered: z.boolean(),
  delta: workbookDeltaSchema,
})
export type LegacyWorkbookDeltaResult = z.infer<typeof legacyWorkbookDeltaResultSchema>

export const mappedRowChangeSchema = z.object({ before: mappedRowSchema, after: mappedRowSchema })
export type MappedRowChange = z.infer<typeof mappedRowChangeSchema>

export const mappedWorkbookDeltaSchema = z.object({
  added: z.array(mappedRowSchema),
  removed: z.array(mappedRowSchema),
  changed: z.array(mappedRowChangeSchema),
})
export type MappedWorkbookDelta = z.infer<typeof mappedWorkbookDeltaSchema>

export const mappedWorkbookDeltaResultSchema = z.object({
  mode: z.literal('mapped'),
  status: z.enum(['no-baseline', 'ok']),
  baselineCapturedAt: z.number().int().safe().nullable(),
  windowCovered: z.boolean(),
  delta: mappedWorkbookDeltaSchema,
})
export type MappedWorkbookDeltaResult = z.infer<typeof mappedWorkbookDeltaResultSchema>

/**
 * The delta over whichever workbook mode is in force. Legacy results carry
 * no mode (the shape is unchanged for old consumers); mapped results say so.
 */
export const workbookDeltaResultSchema = z.union([
  mappedWorkbookDeltaResultSchema,
  legacyWorkbookDeltaResultSchema,
])
export type WorkbookDeltaResult = z.infer<typeof workbookDeltaResultSchema>

export const isMappedDeltaResult = (
  result: WorkbookDeltaResult,
): result is MappedWorkbookDeltaResult => 'mode' in result && result.mode === 'mapped'

/**
 * Converts an exact decimal string (the canonical money text) to integer
 * cents as a decimal string, using string arithmetic only: no Number, no
 * float. Digits past the second decimal round half up. Returns null when the
 * text is not a plain decimal. Used only to express a mapped amount in the
 * legacy cents vocabulary (brief highlights); the canonical value is kept.
 */
/**
 * The longest whole-part digit count `decimalToCents` will expand into a
 * BigInt. 128 digits is far beyond any real amount and bounds the work a
 * hostile cell can ask for; longer values refuse (null) instead of expanding.
 */
export const MAX_DECIMAL_WHOLE_DIGITS = 128

export const decimalToCents = (value: string): string | null => {
  const match = value.trim().match(/^(-?)(\d+(?:\.\d*)?|\.\d+)$/)
  if (!match || match[2] === undefined) return null
  const sign = match[1] === '-' ? '-' : ''
  const body = match[2]
  const dot = body.indexOf('.')
  const whole = dot < 0 ? body : body.slice(0, dot)
  const fraction = dot < 0 ? '' : body.slice(dot + 1)
  if (whole.length > MAX_DECIMAL_WHOLE_DIGITS) return null
  if (fraction.length > 15) return null
  const kept = fraction.padEnd(2, '0').slice(0, 2)
  const roundUp = (fraction[2] ?? '0') >= '5'
  let cents = BigInt(whole === '' ? '0' : whole) * 100n + BigInt(kept)
  if (roundUp) cents += 1n
  if (cents === 0n) return '0'
  return `${sign}${cents.toString()}`
}

/** Header words that suggest each role when a sheet first opens in the mapping card. */
const ROLE_HINTS: Record<WorkbookRole, readonly string[]> = {
  deal: ['deal', 'name', 'opportunity', 'account', 'customer'],
  region: ['region', 'territory', 'area', 'market'],
  stage: ['stage', 'status', 'phase'],
  amount: ['amount', 'value', 'size', 'total', 'price'],
  close: ['close', 'closing', 'closedate', 'expected', 'deadline'],
}

/**
 * A first guess at the five columns from a header row, by case-insensitive
 * whole-word hinting. A suggestion only: the card prefills it and the user
 * confirms or corrects it before saving.
 */
export const suggestColumns = (header: readonly string[]): Partial<WorkbookRoleColumns> => {
  const used = new Set<number>()
  const picked: Partial<WorkbookRoleColumns> = {}
  for (const role of WORKBOOK_ROLES) {
    const hints = ROLE_HINTS[role]
    for (const [index, cell] of header.entries()) {
      if (used.has(index)) continue
      const normalized = cell
        .trim()
        .toLowerCase()
        .replace(/[^a-z ]/g, ' ')
      if (hints.some((hint) => normalized.split(/\s+/).includes(hint))) {
        used.add(index)
        picked[role] = cell
        break
      }
    }
  }
  return picked
}
