import { z } from 'zod'

/**
 * What the one agent knows about the connected calendar. The renderer gets the
 * already-read events, never a path it may read itself, and `connected: false`
 * is the honest state before a calendar file is chosen.
 */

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
})
export type CalendarEventView = z.infer<typeof calendarEventSchema>

export const calendarViewSchema = z.strictObject({
  connected: z.boolean(),
  /** The connected file, or null when none is. */
  path: z.string().nullable(),
  /** Upcoming events in the reader's window, soonest first. */
  events: z.array(calendarEventSchema),
})
export type CalendarView = z.infer<typeof calendarViewSchema>
