import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { win32 } from 'node:path'
import {
  hasCompleteIcsContainer,
  hasExplicitFlowGeneration,
  isExplicitCalendarOccurrence,
  readValidatedCalendarDocument,
} from '../calendar/calendar-file'
import { getCalendarConnectionRevision, getCalendarPath } from '../calendar/calendar-store'
import type { DatabaseHandle } from '../database/database'
import { isGeneratedSampleFile, isSampleCalendarFile } from '../sample-desk'

export type ReviewLink = { sourceId: string; uid: string; startsAt: number; fingerprint: string }
export type ReviewOccurrence = {
  link: ReviewLink
  /** Main-only equality handle, stable across reconnects and moves of one UID. */
  identity: string
  title: string
  sourceLabel: string
  sample: boolean
}
export type CalendarReviewSnapshot = {
  state: 'missing' | 'unavailable' | 'stale' | 'ready'
  occurrences: ReviewOccurrence[]
}

const DAY = 86_400_000
const MAX_FLOW_AGE = 6 * 3_600_000
const MAX_CLOCK_SKEW = 5 * 60_000
const MAX_OCCURRENCES = 50
const digest = (...values: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex')

const stamp = (path: string): string | null => {
  const info = statSync(path, { bigint: true })
  return info.isFile()
    ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
    : null
}

const shortText = (value: string, limit: number): string =>
  Array.from(value.replace(/\s+/gu, ' ').trim()).slice(0, limit).join('')

/** A pinned local read. The hashes are equality handles, never read paths. */
export async function readReviewCalendar(
  database: DatabaseHandle,
  now: number,
): Promise<CalendarReviewSnapshot> {
  const empty = (state: CalendarReviewSnapshot['state']): CalendarReviewSnapshot => ({
    state,
    occurrences: [],
  })
  try {
    const path = getCalendarPath(database)
    if (path === null) return empty('missing')
    const revision = getCalendarConnectionRevision(database)
    const before = stamp(path)
    if (!before) return empty('unavailable')
    const isSample = (): boolean =>
      isSampleCalendarFile(database, path) || isGeneratedSampleFile(database, 'calendar', path)
    const sample = isSample()
    const document = await readValidatedCalendarDocument({
      path,
      now: now - DAY,
      horizonMs: 8 * DAY,
      // Count across the bounded file before capping the returned choices.
      limit: Number.MAX_SAFE_INTEGER,
    })
    if (
      getCalendarPath(database) !== path ||
      getCalendarConnectionRevision(database) !== revision ||
      stamp(path) !== before ||
      isSample() !== sample
    )
      return empty('unavailable')
    if (document.sourceKind === 'ics' && !hasCompleteIcsContainer(document))
      return empty('unavailable')
    if (
      document.sourceKind === 'flow' &&
      (!hasExplicitFlowGeneration(document) ||
        document.generatedAt === null ||
        document.generatedAt < now - MAX_FLOW_AGE ||
        document.generatedAt > now + MAX_CLOCK_SKEW)
    )
      return empty('stale')
    const sourceId = digest('calendar-source-v1', path, revision, sample)
    const sourceLabel = shortText(win32.basename(path), 120) || 'Calendar file'
    const key = (event: (typeof document.events)[number]): string =>
      JSON.stringify([event.uid, event.startsAt])
    const titleOf = (event: (typeof document.events)[number]): string =>
      shortText(event.summary, 180) || 'Untitled event'
    const displayedKey = (event: (typeof document.events)[number]): string =>
      JSON.stringify([titleOf(event), Math.floor(event.startsAt / 60_000)])
    const counts = new Map<string, number>()
    const displayedCounts = new Map<string, number>()
    for (const event of document.events) {
      const id = key(event)
      counts.set(id, (counts.get(id) ?? 0) + 1)
      const label = displayedKey(event)
      displayedCounts.set(label, (displayedCounts.get(label) ?? 0) + 1)
    }
    return {
      state: 'ready',
      occurrences: document.events
        .filter(
          (event) =>
            counts.get(key(event)) === 1 &&
            displayedCounts.get(displayedKey(event)) === 1 &&
            isExplicitCalendarOccurrence(event),
        )
        .slice(0, MAX_OCCURRENCES)
        .map((event) => ({
          link: {
            sourceId,
            uid: digest('calendar-uid-v1', sourceId, event.uid),
            startsAt: event.startsAt,
            fingerprint: digest('calendar-event-v1', event),
          },
          identity: digest('follow-through-review-equality-v1', event.uid),
          title: titleOf(event),
          sourceLabel,
          sample,
        })),
    }
  } catch {
    return empty('unavailable')
  }
}
