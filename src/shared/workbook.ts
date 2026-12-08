import { z } from 'zod'

/** Money is a decimal integer string; it is never converted to a Number. */
export const workbookRowSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  amountCents: z.string().regex(/^-?\d+$/),
  updatedAt: z.iso.datetime(),
})
export type WorkbookRow = z.infer<typeof workbookRowSchema>

export const snapshotSchema = z.object({
  capturedAt: z.number().int().safe(),
  rows: z.array(workbookRowSchema),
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

export const workbookDeltaResultSchema = z.object({
  status: z.enum(['no-baseline', 'ok']),
  baselineCapturedAt: z.number().int().safe().nullable(),
  windowCovered: z.boolean(),
  delta: workbookDeltaSchema,
})
export type WorkbookDeltaResult = z.infer<typeof workbookDeltaResultSchema>
