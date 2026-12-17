import { z } from 'zod'

/**
 * What the one agent knows about the connected calendar. The renderer gets the
 * already-read events, never a path it may read itself, and `connected: false`
 * is the honest state before a calendar file is chosen.
 */

/** Hard caps on what crosses to the renderer: names stay bounded and local. */
export const MAX_ATTENDEE_NAMES = 20
export const MAX_ATTENDEE_NAME_LENGTH = 80
/** Hard cap on a single attendee count, shared by the parser clamp and this schema. */
export const MAX_ATTENDEE_COUNT = 1000
/** Prep items per event, computed in main with no model call. */
export const MAX_PREP_ITEMS = 6

/** One upcoming event, as the calendar reader understood it. */
export const calendarEventSchema = z.strictObject({
  uid: z.string(),
  summary: z.string(),
  /** Epoch milliseconds. */
  startsAt: z.number().int().safe(),
  endsAt: z.number().int().safe().nullable(),
  location: z.string().nullable(),
  /** True when the event covers a whole day rather than a time. */
  allDay: z.boolean(),
  /** How many attendees the file named; 0 when it named none. */
  attendees: z.number().int().nonnegative().max(MAX_ATTENDEE_COUNT),
  /** Attendee display names the file carried, bounded; empty when none. */
  attendeeNames: z.array(z.string().max(MAX_ATTENDEE_NAME_LENGTH)).max(MAX_ATTENDEE_NAMES),
  /** True when another timed event overlaps this one; all-day never conflicts. */
  conflict: z.boolean(),
  /** Deterministic prep steps (confirm-with names plus generic steps), capped. */
  prep: z.array(z.string()).max(MAX_PREP_ITEMS),
})
export type CalendarEventView = z.infer<typeof calendarEventSchema>

/** Which file shape the events were read from. */
export const calendarSourceKindSchema = z.enum(['ics', 'flow'])
export type CalendarSourceKind = z.infer<typeof calendarSourceKindSchema>

export const calendarViewSchema = z.strictObject({
  connected: z.boolean(),
  /** File name only. The field keeps its legacy name, never a directory. */
  path: z
    .string()
    .regex(/^[^/\\]+$/u)
    .nullable(),
  /** Upcoming events in the reader's window, soonest first. */
  events: z.array(calendarEventSchema),
  /** When the source file said it was generated (epoch ms), or null. */
  generatedAt: z.number().int().safe().nullable(),
  /** The shape the connected file was read as, or null when disconnected. */
  sourceKind: calendarSourceKindSchema.nullable(),
})
export type CalendarView = z.infer<typeof calendarViewSchema>
