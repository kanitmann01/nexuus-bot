import { type Breakdown, breakdownSchema } from '../../shared/key-commitment'
import type { CalendarDatabase } from '../calendar/calendar-store'
import { getChecks } from '../calendar/calendar-store'
import { readCommitmentEvents } from '../calendar/commitment'
import { listCommitments } from '../commitment/commitments-store'
import type { DatabaseHandle } from '../database/database'
import type { InboxCardsApi } from '../inbox/inbox-card-service'
import { cardBoundsProblem } from '../inbox/inbox-card-store'
import type { AgentLoopStep } from './agent-loop'
import { type BriefEvent, buildBriefCandidates } from './brief-candidates'

/** The pass order slot for the recommend step; 300/320 stay reserved. */
export const STEP_ORDER_RECOMMEND = 200
/** Reserved slots, declared so later steps land without renumbering. */
export const STEP_ORDER_RANK_RESERVED = 300
export const STEP_ORDER_PREPARE_RESERVED = 320
export const STEP_ORDER_DIGEST_RESERVED = 350

type RecommendDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

interface BreakdownRow {
  readonly cache_key: string
  readonly payload: string
  readonly rowid: number
}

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
    if (!calendar.connected) return { briefs: 0 }

    const rows = deps.database.sqlite
      .prepare('SELECT cache_key, payload, rowid FROM calendar_breakdowns ORDER BY rowid ASC')
      .all() as BreakdownRow[]
    const allBreakdowns = rows
      .map((row) => parseBreakdown(row.payload))
      .filter((breakdown): breakdown is Breakdown => breakdown !== null)
    const ownBreakdown = (event: BriefEvent): Breakdown | null => {
      const prefix = `${event.uid}:`
      const candidates = rows
        .filter((row) => row.cache_key.startsWith(prefix))
        .sort((a, b) => b.rowid - a.rowid)
      for (const row of candidates) {
        const parsed = parseBreakdown(row.payload)
        if (parsed !== null && !parsed.fallback) return parsed
      }
      return null
    }
    const checksFor = (event: BriefEvent): Map<number, boolean> => {
      const checks = new Map<number, boolean>()
      for (const [idx, checked] of getChecks(deps.database, event.uid)) {
        const position = typeof idx === 'bigint' ? Number(idx) : idx
        if (Number.isSafeInteger(position)) checks.set(position, checked)
      }
      return checks
    }
    const listed = listCommitments(deps.database)
    const ownerTexts = listed.ok
      ? listed.data.filter((row) => row.status === 'active').map((row) => row.text)
      : []

    const candidates = buildBriefCandidates({
      now,
      events: calendar.events,
      breakdownForEvent: ownBreakdown,
      allBreakdowns,
      checksForEvent: checksFor,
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
