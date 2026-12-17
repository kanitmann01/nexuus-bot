import { z } from 'zod'

/**
 * The combined view: workbook, calendar and mail pooled into one reading of the
 * work, each source keeping its own honest status.
 */

export const workSourceIdSchema = z.enum(['workbook', 'calendar', 'mail'])
export type WorkSourceId = z.infer<typeof workSourceIdSchema>

/** One source's state. `unavailable` is visible, never silently dropped. */
export const workSourceStateSchema = z.strictObject({
  id: workSourceIdSchema,
  status: z.enum(['ready', 'quiet', 'unavailable', 'paused']),
  count: z.number().int().nonnegative(),
  note: z.string(),
  /**
   * Whether the user has a source here at all. An unconfigured calendar is
   * `unavailable` for honesty in the combined view, but readiness must not
   * treat "never set up" as a degradation. Omitted means configured, so older
   * fixtures stay valid.
   */
  configured: z.boolean().optional(),
})
export type WorkSourceState = z.infer<typeof workSourceStateSchema>

/** One pooled entry; `key` is unique across sources (`<source>:<local id>`). */
export const workItemSchema = z.strictObject({
  key: z.string().min(1),
  source: workSourceIdSchema,
  title: z.string(),
  detail: z.string(),
  at: z.number().int().safe().nullable(),
  /** When an event ends, so an ongoing one can be ranked by its end. */
  endsAt: z.number().int().safe().nullable(),
  /** A whole-day entry shows "All day" instead of a midnight timestamp. */
  allDay: z.boolean(),
})
export type WorkItem = z.infer<typeof workItemSchema>

export const workViewSchema = z.strictObject({
  generatedAt: z.number().int().safe(),
  /** One plain sentence about what the sources say together. */
  note: z.string(),
  sources: z.array(workSourceStateSchema).length(3),
  items: z.array(workItemSchema).max(20),
  /**
   * True while the desk reads the labelled sample folder. Optional so older
   * fixtures stay valid; omitted means not sample. The setup strip and the
   * readiness pill both read this one flag: sample sources never count as set
   * up. Composed in main from `isSampleDataSource`.
   */
  sample: z.boolean().optional(),
})
export type WorkView = z.infer<typeof workViewSchema>
