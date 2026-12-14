import type { LoopStepRow } from '../../shared/agent-loop'
import type { CalendarEvent } from '../calendar/calendar-file'
import type { CalendarDatabase } from '../calendar/calendar-store'
import { readCommitmentEvents } from '../calendar/commitment'
import type { DatabaseHandle } from '../database/database'
import { countTrailChangesSince, getLatestDigest, saveDigest } from '../database/digest-repository'
import { localDayKey } from '../inbox/inbox-card-budget'
import { listWaitingCards } from '../inbox/inbox-card-store'
import type { AgentLoopStep } from './agent-loop'

/** The pass order slot for the digest step, after recommend. */
export const STEP_ORDER_DIGEST = 350

/** Mirrors the brief digest schema cap; the stored text never exceeds it. */
const DIGEST_TEXT_MAX = 1200
const MAX_MEETINGS = 3
const MEETING_SUMMARY_MAX = 80

type DigestDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

const pad2 = (value: number): string => String(value).padStart(2, '0')

const timeStamp = (date: Date): string => `${pad2(date.getHours())}:${pad2(date.getMinutes())}`

const sameLocalDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

/**
 * Step 350: write the one daily digest row, deterministically and with no
 * model call. Every input read is guarded on its own (an unreadable inbox
 * counts zero, unreadable changes read as none, an unreadable calendar
 * drops the meetings line); only the repository write may fail the step,
 * and the pass runner isolates that into one step-failed trail row. While
 * the sample desk is active the step writes nothing, checked at write time.
 * The text carries action names only from the trail, never targets or mail
 * content; meeting subjects are allowed because they already render on the
 * Desk.
 */
export const createDigestStep = (deps: {
  readonly database: DigestDatabase
  readonly isSampleActive: () => boolean
  readonly lastSteps: () => readonly LoopStepRow[]
  readonly waitingCount?: ((now: number) => number) | undefined
  readonly readCalendarEvents?:
    | ((input: { readonly database: CalendarDatabase; readonly now: number }) => Promise<{
        readonly connected: boolean
        readonly events: readonly CalendarEvent[]
      }>)
    | undefined
  readonly dayKey?: ((date: Date) => string) | undefined
  readonly clock?: (() => number) | undefined
}): AgentLoopStep => ({
  name: 'digest',
  order: STEP_ORDER_DIGEST,
  run: async ({ now }) => {
    if (deps.isSampleActive()) return { wrote: 0, sample: true }

    const day = (deps.dayKey ?? localDayKey)(new Date(now))
    const writtenAt = deps.clock?.() ?? now

    let previous: ReturnType<typeof getLatestDigest> = null
    try {
      previous = getLatestDigest(deps.database.sqlite)
    } catch {
      previous = null
    }
    const sinceMs = previous?.writtenAt ?? 0

    const lines: string[] = [`Desk digest for ${day}.`]

    try {
      const steps = deps.lastSteps().filter((row) => row.name !== 'digest')
      if (steps.length > 0) {
        lines.push(
          `Pass: ${steps.map((row) => `${row.name} ${row.ok ? 'ok' : 'failed'}`).join(', ')}.`,
        )
      }
    } catch {
      // A broken status never breaks the digest; the pass line is omitted.
    }

    let waiting = 0
    try {
      waiting = deps.waitingCount?.(now) ?? listWaitingCards(deps.database.sqlite, now).length
    } catch {
      waiting = 0
    }
    lines.push(`Inbox: ${waiting} waiting.`)

    let changes = 0
    try {
      const result = countTrailChangesSince(deps.database.sqlite, sinceMs)
      changes = result.count
      lines.push(
        result.count === 0
          ? 'Changes since the last digest: none.'
          : `Changes since the last digest: ${result.count} (${result.actions.join(', ')}).`,
      )
    } catch {
      lines.push('Changes since the last digest: none.')
    }

    try {
      const readEvents =
        deps.readCalendarEvents ??
        (async (input: { readonly database: CalendarDatabase; readonly now: number }) =>
          readCommitmentEvents({ database: input.database, now: input.now }))
      const calendar = await readEvents({ database: deps.database, now })
      if (calendar.connected) {
        const nowDate = new Date(now)
        const upcoming = calendar.events
          .filter((event) => !event.allDay && (event.endsAt ?? event.startsAt) >= now)
          .sort((a, b) => a.startsAt - b.startsAt)
          .slice(0, MAX_MEETINGS)
        const parts: string[] = []
        for (const event of upcoming) {
          const start = new Date(event.startsAt)
          const stamp = sameLocalDay(start, nowDate)
            ? timeStamp(start)
            : `${new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(start)} ${timeStamp(start)}`
          const summary = event.summary.trim().slice(0, MEETING_SUMMARY_MAX)
          parts.push(summary.length > 0 ? `${stamp} ${summary}` : stamp)
        }
        if (parts.length > 0) lines.push(`Next up: ${parts.join('; ')}.`)
      }
    } catch {
      // An unreadable calendar drops the meetings line only.
    }

    let text = lines.join(' ')
    while (text.length > DIGEST_TEXT_MAX && lines.length > 1) {
      lines.pop()
      text = lines.join(' ')
    }
    if (text.length > DIGEST_TEXT_MAX) text = text.slice(0, DIGEST_TEXT_MAX)

    saveDigest(deps.database.sqlite, { day, text, writtenAt })
    return { wrote: 1, inbox: waiting, changes }
  },
})
