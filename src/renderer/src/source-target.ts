import type { CalendarEventView } from '../../shared/calendar'

/** A one-time renderer focus request, never persisted or sent to a provider. */
export type MeetingTarget = Pick<CalendarEventView, 'uid' | 'startsAt'>

export interface InboxTarget {
  readonly kind: 'item'
  readonly id: string
}

export const SOURCE_LINK =
  'cursor-pointer text-left text-sm text-[var(--text)] underline decoration-[var(--muted)] underline-offset-4 hover:decoration-current'

// Keep both occurrences of a series or a duplicate export, without changing
// the keys of unrelated rows. Create the counter afresh for each render.
export const meetingKeys = () => {
  const copies = new Map<string, number>()
  return (uid: string, startsAt: number): string => {
    const occurrence = `${startsAt}:${uid}`
    const copy = (copies.get(occurrence) ?? 0) + 1
    copies.set(occurrence, copy)
    return `${copy}:${occurrence}`
  }
}
