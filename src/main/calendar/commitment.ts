import { randomUUID } from 'node:crypto'
import {
  type Breakdown,
  breakdownSchema,
  type KeyCommitment,
  type KeyCommitmentCheckRequest,
  type KeyCommitmentEntry,
  type KeyCommitmentMode,
  MAX_BREAKDOWN_LINE,
  MAX_FOLLOWUP_DEADLINE,
} from '../../shared/key-commitment'
import { listCommitments } from '../commitment/commitments-store'
import { beginLocalGenerationCheck, requiresLocalGeneration } from '../database/settings-repository'
import type { ModelClient } from '../model/model-client'
import { type CalendarEvent, CalendarFileError, readCalendarDocument } from './calendar-file'
import {
  bindingMatches,
  type CalendarBinding,
  getCalendarBinding,
  isUniqueOccurrence,
  projectCalendarPlan,
  setPlanItemCheck,
} from './calendar-plan-checks'
import {
  type CalendarDatabase,
  cachedBreakdown,
  pruneBreakdowns,
  saveBreakdown,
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
export const cacheKeyFor = (event: Pick<CalendarEvent, 'uid' | 'startsAt' | 'summary'>): string =>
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
export const readCachedBreakdown = (
  database: CalendarDatabase,
  cacheKey: string,
): Breakdown | null => {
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

/**
 * Read the events for the commitment surfaces (card, brief section, check
 * toggle) with the grace period as a lookback. The calendar reader drops
 * events at its own `now`, so reading at the real now would delete a meeting
 * the moment it ends and the picker's grace would be dead in production.
 * Reading at `now - grace` keeps just-ended meetings alive for the picker,
 * which still judges against the real now. The Calendar page keeps its own
 * read at the real now and is unchanged.
 */
interface CommitmentEvents {
  readonly connected: boolean
  readonly binding: CalendarBinding
  readonly events: readonly CalendarEvent[]
}

const assertCurrentBinding = (database: CalendarDatabase, binding: CalendarBinding): void => {
  if (!bindingMatches(database, binding)) {
    throw new CalendarFileError('unreadable', 'The calendar changed while being read. Try again.')
  }
}

export const readCommitmentEvents = async (input: {
  readonly database: CalendarDatabase
  readonly now: number
}): Promise<CommitmentEvents> => {
  const binding = getCalendarBinding(input.database)
  if (binding.path === null) return { connected: false, binding, events: [] }
  const document = await readCalendarDocument({ path: binding.path, now: input.now - GRACE_MS })
  assertCurrentBinding(input.database, binding)
  return { connected: true, binding, events: document.events }
}

type TimedCommitmentEvents = Pick<CommitmentEvents, 'binding' | 'events'> & { readonly now: number }

export interface SavedCalendarCheck {
  readonly eventId: string
  readonly idx: number
}

export interface KeyCommitmentService {
  readCurrent(input: {
    readonly now: number
    readonly mode: KeyCommitmentMode
  }): Promise<KeyCommitment>
  read(
    input: CommitmentEvents & { readonly now: number; readonly mode?: KeyCommitmentMode },
  ): Promise<KeyCommitment>
  briefSection(
    input: TimedCommitmentEvents,
  ): import('../../shared/brief').BriefCommitment | undefined
  toggleCheck(
    input: TimedCommitmentEvents &
      KeyCommitmentCheckRequest & {
        readonly isActionCurrent: () => boolean
      },
  ): SavedCalendarCheck | null
}

export const createKeyCommitmentService = (input: {
  readonly database: CalendarDatabase
  readonly model: Pick<ModelClient, 'chat'>
  readonly allowAutomaticModel?: () => boolean
}): KeyCommitmentService => {
  const inFlight = new Map<string, Promise<Breakdown>>()

  const generate = (
    event: CalendarEvent,
    cacheKey: string,
    binding: CalendarBinding,
  ): Promise<Breakdown> => {
    const generationKey = JSON.stringify([binding.path, binding.revision, cacheKey])
    const shared = inFlight.get(generationKey)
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
        if (!breakdown.fallback && bindingMatches(input.database, binding)) {
          saveBreakdown(input.database, cacheKey, breakdown)
        }
        return breakdown
      } catch {
        return fallbackBreakdown()
      }
    })()
    inFlight.set(generationKey, task)
    void task.then(() => inFlight.delete(generationKey))
    return task
  }

  const ensureBreakdown = async (
    event: CalendarEvent,
    mode: KeyCommitmentMode,
    binding: CalendarBinding,
  ): Promise<Breakdown> => {
    const cacheKey = cacheKeyFor(event)
    const cached = readCachedBreakdown(input.database, cacheKey)
    if (
      mode === 'cache-only' ||
      requiresLocalGeneration(input.database) ||
      (mode === 'ensure' && input.allowAutomaticModel?.() === false)
    ) {
      return cached ?? fallbackBreakdown()
    }
    if (mode === 'ensure' && cached) return cached
    const breakdown = await generate(event, cacheKey, binding)
    return breakdown.fallback && mode === 'refresh' && cached ? cached : breakdown
  }

  const ownerLists = () => {
    const listed = listCommitments(input.database)
    if (!listed.ok) {
      return { active: [], setAside: [], error: listed.error.code as string | null }
    }
    const newestFirst = [...listed.data].reverse()
    return {
      active: newestFirst.filter((row) => row.status === 'active'),
      setAside: newestFirst.filter((row) => row.status !== 'active'),
      error: null,
    }
  }

  const service: KeyCommitmentService = {
    async readCurrent({ now, mode }) {
      // The sample calendar may outlive the selected sample workbook. Check
      // before file I/O and again in ensureBreakdown just before generation.
      const localOnly = beginLocalGenerationCheck(input.database)
      const permittedBeforeRead = mode !== 'ensure' || input.allowAutomaticModel?.() !== false
      const calendar = await readCommitmentEvents({ database: input.database, now })
      return service.read({
        ...calendar,
        now,
        mode: localOnly() || !permittedBeforeRead ? 'cache-only' : mode,
      })
    },

    async read({ connected, binding, events, now, mode = 'ensure' }) {
      assertCurrentBinding(input.database, binding)
      pruneBreakdowns(input.database, now)
      const owners = ownerLists()
      const key = connected ? pickKeyEvent(events, now) : null
      if (!key) {
        return {
          connected,
          meeting: null,
          breakdown: null,
          subtaskChecks: [],
          followupChecks: [],
          needsCheckReview: false,
          entries: owners.active.map((row) => ({
            source: 'owner' as const,
            id: row.id,
            text: row.text,
          })),
          ownerCommitments: owners.active,
          setAsideCommitments: owners.setAside,
          ownerError: owners.error,
        }
      }
      const candidate = await ensureBreakdown(key, mode, binding)
      assertCurrentBinding(input.database, binding)
      const breakdown =
        readCachedBreakdown(input.database, cacheKeyFor(key)) ??
        (candidate.fallback ? candidate : fallbackBreakdown())
      const plan = breakdown.fallback
        ? null
        : projectCalendarPlan(input.database, {
            binding,
            event: key,
            breakdown,
            uniqueOccurrence: isUniqueOccurrence(events, key),
          })
      const calendarEntries: KeyCommitmentEntry[] = (plan?.items ?? [])
        .filter((item) => item.target !== null)
        .map(({ idx, text, checked }) => ({ source: 'calendar', idx, text, checked }))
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
        subtaskChecks: plan?.items.filter((item) => item.idx < 3) ?? [],
        followupChecks: plan?.items.filter((item) => item.idx >= 3) ?? [],
        needsCheckReview: plan?.needsCheckReview ?? false,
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
        ownerError: owners.error,
      }
    },

    briefSection({ binding, events, now }) {
      assertCurrentBinding(input.database, binding)
      pruneBreakdowns(input.database, now)
      const key = pickKeyEvent(events, now)
      if (!key) return undefined
      const breakdown = readCachedBreakdown(input.database, cacheKeyFor(key))
      if (!breakdown) return undefined
      const plan = projectCalendarPlan(input.database, {
        binding,
        event: key,
        breakdown,
        uniqueOccurrence: isUniqueOccurrence(events, key),
      })
      const tracked = plan.items.filter((item) => item.target !== null)
      if (tracked.length === 0) return undefined
      const openItems = tracked.filter((item) => !item.checked).map((item) => item.text)
      const listed = listCommitments(input.database)
      // An unreadable owner list omits the whole section rather than showing
      // a count of 0 that was never read.
      if (!listed.ok) return undefined
      const ownerOpenCount = listed.data.filter((row) => row.status === 'active').length
      return {
        meetingUid: key.uid,
        meetingSummary: key.summary,
        meetingStartsAt: key.startsAt,
        tracked: true,
        openItems,
        ownerOpenCount,
      }
    },

    toggleCheck({ binding, events, now, checked, isActionCurrent, ...target }) {
      return input.database.orm.transaction((orm) => {
        const database = { ...input.database, orm }
        if (!isActionCurrent() || !bindingMatches(database, binding)) return null
        const key = pickKeyEvent(events, now)
        if (!key || !isUniqueOccurrence(events, key)) return null
        const breakdown = readCachedBreakdown(database, cacheKeyFor(key))
        if (!breakdown) return null
        const plan = projectCalendarPlan(database, {
          binding,
          event: key,
          breakdown,
          uniqueOccurrence: true,
        })
        const item = setPlanItemCheck(database, plan, target, checked)
        return item ? { eventId: key.uid, idx: item.idx } : null
      })
    },
  }
  return service
}
