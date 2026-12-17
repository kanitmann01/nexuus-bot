import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import {
  type Breakdown,
  calendarPlanItemIdSchema,
  calendarPlanRevisionSchema,
  type KeyCommitmentCheckItem,
  type KeyCommitmentCheckTarget,
} from '../../shared/key-commitment'
import { calendarChecks, calendarItemChecks } from '../database/schema'
import type { CalendarEvent } from './calendar-file'
import {
  type CalendarDatabase,
  getCalendarConnectionRevision,
  getCalendarPath,
} from './calendar-store'

export interface CalendarBinding {
  readonly path: string | null
  readonly revision: string
}

export const getCalendarBinding = (database: CalendarDatabase): CalendarBinding => ({
  path: getCalendarPath(database),
  revision: getCalendarConnectionRevision(database),
})

export const bindingMatches = (database: CalendarDatabase, expected: CalendarBinding): boolean => {
  const current = getCalendarBinding(database)
  return current.path === expected.path && current.revision === expected.revision
}

type Occurrence = Pick<CalendarEvent, 'uid' | 'startsAt'>
type PlanEvent = Occurrence & Pick<CalendarEvent, 'summary'>

const digest = (value: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

export const isUniqueOccurrence = (events: readonly Occurrence[], event: Occurrence): boolean =>
  events.filter(({ uid, startsAt }) => uid === event.uid && startsAt === event.startsAt).length ===
  1

const itemsFrom = (breakdown: Breakdown) => [
  ...breakdown.subtasks.map((text, idx) => ({ kind: 'prep', idx, text, deadline: '' }) as const),
  ...breakdown.followups.map(
    ({ text, deadline }, idx) =>
      ({
        kind: 'followup',
        idx: 3 + idx,
        text,
        deadline,
      }) as const,
  ),
]

export interface CalendarPlan {
  readonly items: readonly KeyCommitmentCheckItem[]
  readonly needsCheckReview: boolean
  readonly scopeKey: string
}

export const projectCalendarPlan = (
  database: CalendarDatabase,
  input: {
    readonly binding: CalendarBinding
    readonly event: PlanEvent
    readonly breakdown: Breakdown
    readonly uniqueOccurrence: boolean
  },
): CalendarPlan => {
  const { binding, event } = input
  const scopeKey = digest([
    'calendar-occurrence-v1',
    binding.path,
    binding.revision,
    event.uid,
    event.startsAt,
  ])
  const rows = itemsFrom(input.breakdown)
  const itemIds = rows.map(({ kind, text, deadline }) =>
    calendarPlanItemIdSchema.parse(digest(['calendar-plan-item-v1', kind, text, deadline])),
  )
  const planRevision = calendarPlanRevisionSchema.parse(
    digest(['calendar-plan-v1', scopeKey, event.summary, itemIds]),
  )
  const canTrack = input.uniqueOccurrence && binding.path !== null && !input.breakdown.fallback
  const marks = canTrack
    ? new Set(
        database.orm
          .select({ itemKey: calendarItemChecks.itemKey })
          .from(calendarItemChecks)
          .where(
            and(eq(calendarItemChecks.scopeKey, scopeKey), eq(calendarItemChecks.checked, true)),
          )
          .all()
          .map(({ itemKey }) => itemKey),
      )
    : new Set<string>()
  const items = rows.map(({ idx, text, deadline }, index): KeyCommitmentCheckItem => {
    const itemId = itemIds[index]
    if (
      !canTrack ||
      itemId === undefined ||
      itemIds.indexOf(itemId) !== itemIds.lastIndexOf(itemId)
    ) {
      return { idx, text, deadline, target: null, checked: false }
    }
    return { idx, text, deadline, target: { planRevision, itemId }, checked: marks.has(itemId) }
  })
  const needsCheckReview =
    canTrack &&
    database.orm
      .select({ idx: calendarChecks.idx })
      .from(calendarChecks)
      .where(and(eq(calendarChecks.eventId, event.uid), eq(calendarChecks.checked, true)))
      .get() !== undefined

  return { items, needsCheckReview, scopeKey }
}

export const checkTargetMatches = (
  current: KeyCommitmentCheckTarget | null,
  target: KeyCommitmentCheckTarget,
): boolean => current?.planRevision === target.planRevision && current.itemId === target.itemId

export const setPlanItemCheck = (
  database: CalendarDatabase,
  plan: CalendarPlan,
  target: KeyCommitmentCheckTarget,
  checked: boolean,
): KeyCommitmentCheckItem | null => {
  const item = plan.items.find((current) => checkTargetMatches(current.target, target))
  if (!item) return null
  database.orm
    .insert(calendarItemChecks)
    .values({ scopeKey: plan.scopeKey, itemKey: target.itemId, checked })
    .onConflictDoUpdate({
      target: [calendarItemChecks.scopeKey, calendarItemChecks.itemKey],
      set: { checked },
    })
    .run()
  return item
}
