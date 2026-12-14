import { randomUUID } from 'node:crypto'
import {
  type Breakdown,
  breakdownSchema,
  type KeyCommitment,
  type KeyCommitmentEntry,
  MAX_BREAKDOWN_LINE,
  MAX_FOLLOWUP_DEADLINE,
} from '../../shared/key-commitment'
import { listCommitments } from '../commitment/commitments-store'
import type { ModelClient } from '../model/model-client'
import type { CalendarEvent } from './calendar-file'
import {
  type CalendarDatabase,
  cachedBreakdown,
  getChecks,
  saveBreakdown,
  setCheck,
} from './calendar-store'
import { GENERIC_PREP_STEPS } from './calendar-view'

/**
 * Today's key commitment: the earliest timed meeting today that has not
 * ended (15 minutes of overrun grace), its model breakdown cached per
 * `<uid>:<startIso>:<subject>`, and its persistent checks, composed with the
 * owner's own commitments into one list.
 *
 * Deviations from the legacy Agent Desk bridge, both deliberate: all-day
 * events are never the key commitment (they stay on the Calendar page), and
 * generation happens only on a visible card read or an explicit refresh,
 * never from a timer, the brief, or the background.
 *
 * Checks are keyed by event id and subtask position, so when a cache key
 * changes (the meeting moved or was renamed) a fresh breakdown inherits the
 * checks at the same positions. They are never silently cleared.
 */

const GRACE_MS = 15 * 60_000
const MAX_PROMPT_SUBJECT = 200

/** The generic fallback marks un-tracked advice; it is never cached. */
export const fallbackBreakdown = (): Breakdown => ({
  subtasks: [...GENERIC_PREP_STEPS],
  followups: [],
  fallback: true,
})

/**
 * Pick the key event: the earliest timed event starting today whose end is
 * not more than the grace period in the past. An event with no end lasts at
 * its start instant. All-day events are excluded by design.
 */
export const pickKeyEvent = (
  events: readonly CalendarEvent[],
  now: number,
): CalendarEvent | null => {
  const today = new Date(now)
  const isToday = (startsAt: number): boolean => {
    const start = new Date(startsAt)
    return (
      start.getFullYear() === today.getFullYear() &&
      start.getMonth() === today.getMonth() &&
      start.getDate() === today.getDate()
    )
  }
  const candidates = events
    .filter((event) => !event.allDay && isToday(event.startsAt))
    .filter((event) => (event.endsAt ?? event.startsAt) >= now - GRACE_MS)
    .sort((a, b) => a.startsAt - b.startsAt || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0))
  return candidates[0] ?? null
}

/** The cache key: moving or renaming the meeting produces a fresh breakdown. */
export const cacheKeyFor = (event: CalendarEvent): string =>
  `${event.uid}:${new Date(event.startsAt).toISOString()}:${event.summary}`

const localTime = (epochMs: number): string => {
  const date = new Date(epochMs)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * The one prompt sent for a breakdown. It carries the subject (bounded), the
 * local time window, and the attendee count only: never attendee names, a
 * location, or any mail content.
 */
export const breakdownPrompt = (event: CalendarEvent): string => {
  const subject = event.summary.slice(0, MAX_PROMPT_SUBJECT)
  const end = event.endsAt ?? event.startsAt
  const when = `${localTime(event.startsAt)}-${localTime(end)}`
  const count = event.attendees > 0 ? `, ${event.attendees} attendees` : ''
  return (
    `Meeting: ${subject}, today ${when}${count}. I need to prepare. Reply with JSON only: ` +
    '{"subtasks": ["three short preparation steps"], ' +
    '"followups": [{"text": "a follow-up I owe", "deadline": "when it is due"}]} ' +
    'At most 3 subtasks and 2 followups.'
  )
}

const boundedLine = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/gu, ' ').trim().slice(0, MAX_BREAKDOWN_LINE)
  return text.length > 0 ? text : null
}

/**
 * Parse a model reply strictly: JSON only (code fences tolerated like the
 * legacy bridge), at most 3 subtasks and 2 follow-ups, every line bounded.
 * Any surprise becomes the labelled fallback rather than an error.
 */
export const parseBreakdown = (text: string): Breakdown => {
  let stripped = text.trim()
  if (stripped.startsWith('```')) {
    stripped = stripped.replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/, '')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(stripped)
  } catch {
    return fallbackBreakdown()
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fallbackBreakdown()
  }
  const record = parsed as Record<string, unknown>
  const rawSubtasks = Array.isArray(record.subtasks) ? record.subtasks : []
  const subtasks = rawSubtasks
    .map(boundedLine)
    .filter((line): line is string => line !== null)
    .slice(0, 3)
  const rawFollowups = Array.isArray(record.followups) ? record.followups : []
  const followups = rawFollowups
    .flatMap((entry) => {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return []
      const followup = entry as Record<string, unknown>
      const line = boundedLine(followup.text)
      if (line === null) return []
      const deadline =
        typeof followup.deadline === 'string'
          ? followup.deadline.replace(/\s+/gu, ' ').trim().slice(0, MAX_FOLLOWUP_DEADLINE)
          : ''
      return [{ text: line, deadline }]
    })
    .slice(0, 2)
  if (subtasks.length === 0) {
    return { ...fallbackBreakdown(), followups }
  }
  return { subtasks, followups, fallback: false }
}

/** A cached payload is trusted only when it still parses as a real breakdown. */
const readCached = (database: CalendarDatabase, cacheKey: string): Breakdown | null => {
  let cached: unknown
  try {
    cached = cachedBreakdown(database, cacheKey)
  } catch {
    return null
  }
  if (cached === null) return null
  const parsed = breakdownSchema.safeParse(cached)
  // A fallback is never written by this service; one found cached is unusable
  // and regenerates, so a hand-edited cache cannot freeze generic steps.
  return parsed.success && !parsed.data.fallback ? parsed.data : null
}

export interface KeyCommitmentService {
  /** Compose the card read model from already-read events. */
  read(input: {
    readonly connected: boolean
    readonly events: readonly CalendarEvent[]
    readonly now: number
  }): Promise<KeyCommitment>
  /** The brief section, read from the cache only. Never calls the model. */
  briefSection(input: {
    readonly events: readonly CalendarEvent[]
    readonly now: number
  }): import('../../shared/brief').BriefCommitment | undefined
  /** Persist one check; refuses unless a tracked breakdown backs it. */
  toggleCheck(input: {
    readonly eventId: string
    readonly idx: number
    readonly checked: boolean
    readonly now: number
    readonly events: readonly CalendarEvent[]
  }): boolean
}

export const createKeyCommitmentService = (input: {
  readonly database: CalendarDatabase
  readonly model: Pick<ModelClient, 'chat'>
}): KeyCommitmentService => {
  const inFlight = new Map<string, Promise<Breakdown>>()

  const generate = async (event: CalendarEvent, cacheKey: string): Promise<Breakdown> => {
    const shared = inFlight.get(cacheKey)
    if (shared) return shared
    const task = (async (): Promise<Breakdown> => {
      try {
        const outcome = await input.model.chat({
          prompt: breakdownPrompt(event),
          purpose: 'calendar',
          callId: randomUUID(),
        })
        if (!outcome.ok) return fallbackBreakdown()
        const breakdown = parseBreakdown(outcome.data.text)
        if (!breakdown.fallback) {
          saveBreakdown(input.database, cacheKey, breakdown)
        }
        return breakdown
      } catch {
        return fallbackBreakdown()
      } finally {
        inFlight.delete(cacheKey)
      }
    })()
    inFlight.set(cacheKey, task)
    return task
  }

  const ensureBreakdown = async (
    event: CalendarEvent,
  ): Promise<{ breakdown: Breakdown; tracked: boolean }> => {
    const cacheKey = cacheKeyFor(event)
    const cached = readCached(input.database, cacheKey)
    if (cached) return { breakdown: cached, tracked: true }
    const breakdown = await generate(event, cacheKey)
    return { breakdown, tracked: !breakdown.fallback }
  }

  const ownerLists = () => {
    const listed = listCommitments(input.database)
    const all = listed.ok ? listed.data : []
    const newestFirst = [...all].reverse()
    return {
      active: newestFirst.filter((row) => row.status === 'active'),
      setAside: newestFirst.filter((row) => row.status !== 'active'),
    }
  }

  return {
    async read({ connected, events, now }) {
      const owners = ownerLists()
      const key = connected ? pickKeyEvent(events, now) : null
      if (!key) {
        return {
          connected,
          meeting: null,
          breakdown: null,
          subtaskChecks: [],
          followupChecks: [],
          entries: owners.active.map((row) => ({
            source: 'owner' as const,
            id: row.id,
            text: row.text,
          })),
          ownerCommitments: owners.active,
          setAsideCommitments: owners.setAside,
        }
      }
      const { breakdown, tracked } = await ensureBreakdown(key)
      const checks = tracked ? getChecks(input.database, key.uid) : new Map()
      const subtaskChecks = breakdown.subtasks.map((text, position) => ({
        idx: position,
        text,
        deadline: '',
        checked: checks.get(position) ?? false,
      }))
      const followupChecks = breakdown.followups.map((followup, position) => ({
        idx: 3 + position,
        text: followup.text,
        deadline: followup.deadline,
        checked: checks.get(3 + position) ?? false,
      }))
      const calendarEntries: KeyCommitmentEntry[] = tracked
        ? [
            ...subtaskChecks.map((item) => ({
              source: 'calendar' as const,
              idx: item.idx,
              text: item.text,
              checked: item.checked,
            })),
            ...followupChecks.map((item) => ({
              source: 'calendar' as const,
              idx: item.idx,
              text: item.text,
              checked: item.checked,
            })),
          ]
        : []
      return {
        connected,
        meeting: {
          uid: key.uid,
          summary: key.summary,
          startsAt: key.startsAt,
          endsAt: key.endsAt,
          attendeeCount: key.attendees,
        },
        breakdown,
        subtaskChecks: tracked ? subtaskChecks : [],
        followupChecks: tracked ? followupChecks : [],
        entries: [
          ...calendarEntries,
          ...owners.active.map((row) => ({
            source: 'owner' as const,
            id: row.id,
            text: row.text,
          })),
        ],
        ownerCommitments: owners.active,
        setAsideCommitments: owners.setAside,
      }
    },

    briefSection({ events, now }) {
      const key = pickKeyEvent(events, now)
      if (!key) return undefined
      const cached = readCached(input.database, cacheKeyFor(key))
      if (!cached) return undefined
      const checks = getChecks(input.database, key.uid)
      const openItems = [
        ...cached.subtasks.map((text, position) => ({ text, idx: position })),
        ...cached.followups.map((followup, position) => ({
          text: followup.text,
          idx: 3 + position,
        })),
      ]
        .filter((item) => checks.get(item.idx) !== true)
        .slice(0, 5)
        .map((item) => item.text)
      const listed = listCommitments(input.database)
      const ownerOpenCount = listed.ok
        ? listed.data.filter((row) => row.status === 'active').length
        : 0
      return {
        meetingUid: key.uid,
        meetingSummary: key.summary,
        meetingStartsAt: key.startsAt,
        tracked: true,
        openItems,
        ownerOpenCount,
      }
    },

    toggleCheck({ eventId, idx, checked, now, events }) {
      const key = pickKeyEvent(events, now)
      if (!key || key.uid !== eventId) return false
      if (!readCached(input.database, cacheKeyFor(key))) return false
      setCheck(input.database, eventId, idx, checked)
      return true
    },
  }
}
