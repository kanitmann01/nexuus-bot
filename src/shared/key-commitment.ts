import { z } from 'zod'
import { commitmentSchema } from './commitment'

/**
 * Today's key commitment contract: the earliest timed meeting today that has
 * not ended, its tracked breakdown and persistent checks, plus the owner's
 * own commitments in one list. Nothing here carries attendee names, a
 * location, a file path, or any mail content: the meeting crosses as its
 * subject, its local times, and an attendee count only.
 */

/** Caps matching the one model call: at most 3 subtasks and 2 follow-ups. */
export const MAX_SUBTASKS = 3
export const MAX_FOLLOWUPS = 2
/** Bounds on one breakdown line and one follow-up deadline, in characters. */
export const MAX_BREAKDOWN_LINE = 240
export const MAX_FOLLOWUP_DEADLINE = 80
/** Label for a generic fallback breakdown, which is never tracked. */
export const KEY_COMMITMENT_FALLBACK_LABEL = 'General steps, not tracked'

const lineSchema = (max: number) => z.string().trim().min(1).max(max)

export const breakdownFollowupSchema = z.strictObject({
  text: lineSchema(MAX_BREAKDOWN_LINE),
  deadline: z.string().max(MAX_FOLLOWUP_DEADLINE),
})
export type BreakdownFollowup = z.infer<typeof breakdownFollowupSchema>

/**
 * One model breakdown. `fallback: true` marks the generic steps used when no
 * model answer could be had: they are labelled, not tracked, never cached,
 * and never counted as commitments anywhere downstream.
 */
export const breakdownSchema = z.strictObject({
  subtasks: z.array(lineSchema(MAX_BREAKDOWN_LINE)).max(MAX_SUBTASKS),
  followups: z.array(breakdownFollowupSchema).max(MAX_FOLLOWUPS),
  fallback: z.boolean(),
})
export type Breakdown = z.infer<typeof breakdownSchema>

/** The key meeting as the renderer may see it: no names, no location. */
export const keyMeetingSchema = z.strictObject({
  uid: z.string().min(1),
  summary: z.string(),
  /** Epoch milliseconds. */
  startsAt: z.number().int().safe(),
  /** Epoch milliseconds, or null when the event named no end. */
  endsAt: z.number().int().safe().nullable(),
  /** How many attendees the calendar named; names never cross. */
  attendeeCount: z.number().int().nonnegative(),
})
export type KeyMeeting = z.infer<typeof keyMeetingSchema>

export const calendarPlanRevisionSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/u)
  .brand<'CalendarPlanRevision'>()
export const calendarPlanItemIdSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/u)
  .brand<'CalendarPlanItemId'>()
export const keyCommitmentCheckTargetSchema = z.strictObject({
  planRevision: calendarPlanRevisionSchema,
  itemId: calendarPlanItemIdSchema,
})
export type KeyCommitmentCheckTarget = z.infer<typeof keyCommitmentCheckTargetSchema>

const calendarCheckDisplaySchema = z.strictObject({
  idx: z.number().int().min(0).max(4),
  text: z.string(),
  deadline: z.string(),
})

export const keyCommitmentCheckItemSchema = z.union([
  calendarCheckDisplaySchema.extend({
    target: keyCommitmentCheckTargetSchema,
    checked: z.boolean(),
  }),
  calendarCheckDisplaySchema.extend({ target: z.null(), checked: z.literal(false) }),
])
export type KeyCommitmentCheckItem = z.infer<typeof keyCommitmentCheckItemSchema>

/**
 * One entry of the unified list: calendar items first, owner commitments
 * newest first, each tagged with its source. A fallback breakdown never
 * appears here, because its steps are not tracked commitments.
 */
export const keyCommitmentEntrySchema = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('calendar'),
    idx: z.number().int().min(0).max(4),
    text: z.string(),
    checked: z.boolean(),
  }),
  z.strictObject({
    source: z.literal('owner'),
    id: z.string(),
    text: z.string(),
  }),
])
export type KeyCommitmentEntry = z.infer<typeof keyCommitmentEntrySchema>

/** The read model behind the Desk commitment card. */
export const keyCommitmentSchema = z.strictObject({
  /** False when no calendar file is chosen; owner commitments still list. */
  connected: z.boolean(),
  /** The key meeting, or null when today has no timed meeting left. */
  meeting: keyMeetingSchema.nullable(),
  /** The breakdown to show, or null when there is no key meeting. */
  breakdown: breakdownSchema.nullable(),
  subtaskChecks: z.array(keyCommitmentCheckItemSchema).max(MAX_SUBTASKS),
  followupChecks: z.array(keyCommitmentCheckItemSchema).max(MAX_FOLLOWUPS),
  needsCheckReview: z.boolean(),
  /** The unified list: tracked calendar items, then active owner rows. */
  entries: z.array(keyCommitmentEntrySchema),
  /** Active owner commitments, newest first. */
  ownerCommitments: z.array(commitmentSchema),
  /** Finished or set-aside owner commitments, newest first, for reopening. */
  setAsideCommitments: z.array(commitmentSchema),
  /**
   * Typed refusal code when the owner commitments could not be read, so the
   * card shows an error instead of an empty list and counts never read as 0.
   */
  ownerError: z.string().nullable(),
})
export type KeyCommitment = z.infer<typeof keyCommitmentSchema>

/**
 * How a read may treat the model. Generation (egress) happens only for
 * `ensure` (the card's first read) and `refresh` (the explicit Refresh
 * button). `cache-only` serves the cached breakdown or the labelled fallback
 * and never calls the model; the card uses it for post-action reloads so an
 * owner action can never trigger unlisted egress.
 */
export const keyCommitmentModeSchema = z.enum(['ensure', 'refresh', 'cache-only'])
export type KeyCommitmentMode = z.infer<typeof keyCommitmentModeSchema>

/** Reading the key commitment takes a generation mode; absent means `ensure`. */
export const keyCommitmentGetRequestSchema = z.strictObject({
  mode: keyCommitmentModeSchema.optional(),
})

export const keyCommitmentCheckRequestSchema = keyCommitmentCheckTargetSchema.extend({
  checked: z.boolean(),
})
export type KeyCommitmentCheckRequest = z.infer<typeof keyCommitmentCheckRequestSchema>
