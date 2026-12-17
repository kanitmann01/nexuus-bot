import { z } from 'zod'

/**
 * The one freshness read model for the three local sources. Strict and
 * bounded: a row carries an id, a state in plain words, when main last read
 * the source, when the source itself said it was made, a file name only
 * (never a path) and one bounded note. No cell, event or subject content
 * ever crosses on this model.
 */
export const SOURCE_IDS = ['workbook', 'calendar', 'mail'] as const
export type SourceId = (typeof SOURCE_IDS)[number]

export const SOURCE_STATES = [
  'fresh',
  'stale',
  'locked',
  'unreadable',
  'missing',
  'not-configured',
  'never-read',
  'paused',
] as const
export type SourceState = (typeof SOURCE_STATES)[number]

export const sourceFreshnessRowSchema = z.strictObject({
  id: z.enum(SOURCE_IDS),
  state: z.enum(SOURCE_STATES),
  /**
   * Epoch ms of the last successful read of this source, or null when it has
   * never been read successfully (mail rows carry the mail watch's checkedAt
   * instead, which is its last completed check). Failure rows keep the last
   * successful time for their path; they never borrow attempt time.
   */
  lastReadAt: z.number().int().nonnegative().nullable(),
  /** Epoch ms the source itself reported (calendar generatedAt, workbook mtime), or null. */
  sourceAt: z.number().int().nonnegative().nullable(),
  /** Base name only, never a directory path. */
  fileName: z.string().max(255).nullable(),
  note: z.string().max(160),
})
export type SourceFreshnessRow = z.infer<typeof sourceFreshnessRowSchema>

export const sourcesFreshnessSchema = z.strictObject({
  sources: z.array(sourceFreshnessRowSchema).max(3),
})
export type SourcesFreshness = z.infer<typeof sourcesFreshnessSchema>

/** `sources:read-now` names one source; main owns the poll behind it. */
export const sourceReadNowRequestSchema = z.strictObject({ source: z.enum(SOURCE_IDS) })
export type SourceReadNowRequest = z.infer<typeof sourceReadNowRequestSchema>
