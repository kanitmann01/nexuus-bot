import { z } from 'zod'

const centsSchema = z.string().regex(/^-?\d+$/)

export const briefHighlightSchema = z.strictObject({
  kind: z.enum(['changed', 'added', 'removed']),
  id: z.string(),
  text: z.string(),
  amountCents: centsSchema,
  deltaCents: centsSchema.nullable(),
})

export const briefCountsSchema = z.strictObject({
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
})

export const briefWorkbookSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('missing'),
    reason: z.enum(['no_data_source', 'file_missing']),
    expectedPath: z.string(),
  }),
  z.strictObject({ status: z.literal('invalid'), expectedPath: z.string() }),
  z.strictObject({ status: z.literal('no-baseline') }),
  z.strictObject({
    status: z.literal('ok'),
    baselineCapturedAt: z.number().int().safe(),
    windowCovered: z.boolean(),
    counts: briefCountsSchema,
    highlights: z.array(briefHighlightSchema).max(3),
  }),
])

export const briefInboxItemSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  source: z.string(),
  receivedAt: z.number().int().safe(),
})

export const briefInboxSchema = z.strictObject({
  unreadCount: z.number().int().nonnegative(),
  items: z.array(briefInboxItemSchema).max(3),
})

const briefCallSchema = z.strictObject({ id: z.string(), purpose: z.literal('brief') })

export const briefNarrativeSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    text: z.string().min(1),
    call: briefCallSchema,
    manifest: z.array(z.string()),
  }),
  z.strictObject({
    status: z.literal('error'),
    message: z.string().min(1),
    call: briefCallSchema.nullable(),
    manifest: z.array(z.string()),
    retryable: z.boolean(),
    /** Which control recovers the failure; absent means Retry. */
    action: z.enum(['retry', 'settings']).optional(),
  }),
])

export const briefSchema = z.strictObject({
  generatedAt: z.number().int().safe(),
  workbook: briefWorkbookSchema,
  inbox: briefInboxSchema,
  narrative: briefNarrativeSchema.optional(),
})
export type Brief = z.infer<typeof briefSchema>
