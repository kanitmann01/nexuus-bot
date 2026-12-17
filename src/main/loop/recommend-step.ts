import { type Breakdown, breakdownSchema } from '../../shared/key-commitment'
import {
  bindingMatches,
  type CalendarBinding,
  isUniqueOccurrence,
  projectCalendarPlan,
} from '../calendar/calendar-plan-checks'
import type { CalendarDatabase } from '../calendar/calendar-store'
import { cacheKeyFor, readCachedBreakdown, readCommitmentEvents } from '../calendar/commitment'
import { listCommitments } from '../commitment/commitments-store'
import type { DatabaseHandle } from '../database/database'
import type { InboxCardsApi } from '../inbox/inbox-card-service'
import { cardBoundsProblem } from '../inbox/inbox-card-store'
import type { AgentLoopStep } from './agent-loop'
import { type BriefEvent, buildBriefCandidates } from './brief-candidates'

/** The pass order slot for the recommend step; 300/320 stay reserved and 350 is the digest step. */
export const STEP_ORDER_RECOMMEND = 200
/** Reserved slots, declared so later steps land without renumbering. */
export const STEP_ORDER_RANK_RESERVED = 300
export const STEP_ORDER_PREPARE_RESERVED = 320

type RecommendDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

const parseBreakdown = (payload: string): Breakdown | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  const checked = breakdownSchema.safeParse(parsed)
  return checked.success ? checked.data : null
}

/**
 * Step 200: file one pre-meeting brief card per meeting worth briefing.
 * Deterministic and model-free. Calendar events come through the existing
 * validated commitment reader path; a calendar read failure propagates so
 * the loop isolates this step, writes its step-failed trail row and still
 * completes the pass. While the sample desk is active the step reads but
 * files nothing, checked at filing time.
 */
export const createRecommendStep = (deps: {
  readonly database: RecommendDatabase & CalendarDatabase
  readonly cards: Pick<InboxCardsApi, 'add' | 'findByDedupeKeyAnyStatus'>
  readonly isSampleActive: () => boolean
  readonly readCalendarEvents?: (input: {
    readonly database: RecommendDatabase & CalendarDatabase
    readonly now: number
  }) => Promise<{
    readonly connected: boolean
    readonly binding: CalendarBinding
    readonly events: readonly BriefEvent[]
  }>
}): AgentLoopStep => ({
  name: 'recommend',
  order: STEP_ORDER_RECOMMEND,
  run: async ({ now }) => {
    const readEvents =
      deps.readCalendarEvents ??
      (async (input: {
        readonly database: RecommendDatabase & CalendarDatabase
        readonly now: number
      }) => readCommitmentEvents({ database: input.database, now: input.now }))
    const calendar = await readEvents({ database: deps.database, now })
    if (!calendar.connected || !bindingMatches(deps.database, calendar.binding))
      return { briefs: 0 }

    const rows = deps.database.sqlite
      .prepare('SELECT payload FROM calendar_breakdowns ORDER BY rowid ASC')
      .all() as { payload: string }[]
    const allBreakdowns = rows
      .map((row) => parseBreakdown(row.payload))
      .filter((breakdown): breakdown is Breakdown => breakdown !== null)
    const openPrepForEvent = (event: BriefEvent): readonly string[] => {
      const breakdown = readCachedBreakdown(deps.database, cacheKeyFor(event))
      if (!breakdown) return []
      const plan = projectCalendarPlan(deps.database, {
        binding: calendar.binding,
        event,
        breakdown,
        uniqueOccurrence: isUniqueOccurrence(calendar.events, event),
      })
      return plan.items
        .filter((item) => item.idx < 3 && item.target !== null && !item.checked)
        .map((item) => item.text)
    }
    const listed = listCommitments(deps.database)
    const ownerTexts = listed.ok
      ? listed.data.filter((row) => row.status === 'active').map((row) => row.text)
      : []

    const candidates = buildBriefCandidates({
      now,
      events: calendar.events,
      openPrepForEvent,
      allBreakdowns,
      ownerCommitmentTexts: ownerTexts,
      hasBrief: (meetingId) => deps.cards.findByDedupeKeyAnyStatus(`brief:${meetingId}`) !== null,
    })

    let filed = 0
    for (const candidate of candidates) {
      if (deps.isSampleActive()) break
      if (cardBoundsProblem(candidate.card) !== null) continue
      const result = deps.cards.add(candidate.card)
      if (result.outcome === 'added') filed++
    }
    return { briefs: filed }
  },
})
