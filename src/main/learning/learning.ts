import { randomUUID } from 'node:crypto'
import { desc, inArray } from 'drizzle-orm'
import type { DatabaseHandle } from '../database/database'
import { type FeedbackEventRow, feedbackEvents } from '../database/schema'
import type { MemoryGate, MemoryRecord, MemoryResult } from '../memory/memory-gate'

/** What Kanit did with a proposal. The event is stored; the belief is concluded later. */
export type FeedbackKind = 'accepted' | 'dismissed'

export interface FeedbackEvent {
  readonly id: string
  readonly kind: FeedbackKind
  readonly action: string
  readonly itemId: string
  readonly proposalId: string
  readonly createdAt: Date
}

export type FeedbackTarget = Pick<FeedbackEvent, 'action' | 'itemId' | 'proposalId'>

/** A stated conclusion plus the interaction ids it was generalised from. */
export interface BeliefProposal {
  readonly action: string
  readonly statement: string
  readonly evidence: readonly string[]
}

/** Two decisions are the minimum for a conclusion; one event is never a preference. */
const MIN_REPEATS = 2

const toEvent = (row: FeedbackEventRow): FeedbackEvent => ({
  ...row,
  kind: row.kind as FeedbackKind,
})

export const createFeedbackLedger = ({ database }: { readonly database: DatabaseHandle }) => {
  const { orm, sqlite } = database
  const record = (kind: FeedbackKind, target: FeedbackTarget): FeedbackEvent => {
    const event: FeedbackEvent = { id: randomUUID(), kind, ...target, createdAt: new Date() }
    orm.insert(feedbackEvents).values(event).run()
    return event
  }
  const list = (): FeedbackEvent[] =>
    orm
      .select()
      .from(feedbackEvents)
      .orderBy(desc(feedbackEvents.createdAt), desc(feedbackEvents.id))
      .all()
      .map(toEvent)
  const byIds = (ids: readonly string[]): FeedbackEvent[] =>
    ids.length === 0
      ? []
      : orm
          .select()
          .from(feedbackEvents)
          .where(inArray(feedbackEvents.id, [...ids]))
          .all()
          .map(toEvent)
  const has = (kind: FeedbackKind, action: string, itemId: string): boolean =>
    sqlite
      .prepare(
        'SELECT 1 FROM feedback_events WHERE kind = ? AND action = ? AND item_id = ? LIMIT 1',
      )
      .get(kind, action, itemId) !== undefined
  return {
    record,
    list,
    byIds,
    /** Accepted or dismissed: a settled target is never proposed again. */
    wasDecided: (action: string, itemId: string): boolean =>
      has('accepted', action, itemId) || has('dismissed', action, itemId),
  }
}

const statementFor = (action: string, accepted: number, dismissed: number): string =>
  accepted === 0
    ? `Kanit has dismissed ${action} ${dismissed} times; do not propose it again.`
    : dismissed === 0
      ? `Kanit has accepted ${action} ${accepted} times; it is a safe default.`
      : `Kanit's decisions on ${action} are mixed (${accepted} accepted, ${dismissed} dismissed); ask before acting.`

/** One defensible conclusion from repeated feedback; mixed stays a cautious "ask". */
export const concludeFromFeedback = (events: readonly FeedbackEvent[]): BeliefProposal | null => {
  const groups = new Map<string, FeedbackEvent[]>()
  for (const event of events) groups.set(event.action, [...(groups.get(event.action) ?? []), event])
  for (const [action, group] of groups) {
    if (group.length < MIN_REPEATS) continue
    const accepted = group.filter((event) => event.kind === 'accepted').length
    return {
      action,
      statement: statementFor(action, accepted, group.length - accepted),
      evidence: group.map((event) => event.id),
    }
  }
  return null
}

/** The agent's learning tools: feedback is the event, memory is the belief, the gate writes it. */
export const createLearning = ({
  database,
  memory,
}: {
  readonly database: DatabaseHandle
  readonly memory: MemoryGate
}) => {
  const feedback = createFeedbackLedger({ database })
  const conclude = (): BeliefProposal | null => concludeFromFeedback(feedback.list())
  const keep = (proposal?: BeliefProposal | null): MemoryResult => {
    const belief = proposal ?? conclude()
    if (!belief)
      return {
        ok: false,
        error: { code: 'NO_CONCLUSION', message: 'Not enough repeated feedback for a belief.' },
      }
    const reason = `generalised from ${belief.evidence.length} owner decisions`
    const recalled = memory.request({
      op: 'recall',
      actor: 'agent',
      reason: 'check for an earlier belief about this action',
      query: belief.action,
    })
    const prior =
      recalled.ok && Array.isArray(recalled.data)
        ? recalled.data.find((row) => row.kind === 'belief' && row.content.includes(belief.action))
        : undefined
    if (prior?.content === belief.statement) return { ok: true, data: prior }
    if (prior)
      return memory.request({
        op: 'correct',
        actor: 'agent',
        id: prior.id,
        content: belief.statement,
        reason,
        evidence: belief.evidence,
      })
    return memory.request({
      op: 'remember',
      actor: 'agent',
      kind: 'belief',
      content: belief.statement,
      reason,
      evidence: belief.evidence,
    })
  }
  const explain = (
    id: string,
  ): { readonly belief: MemoryRecord; readonly evidence: readonly FeedbackEvent[] } | null => {
    const result = memory.request({
      op: 'explain',
      actor: 'agent',
      reason: 'show the evidence',
      id,
    })
    if (!result.ok || Array.isArray(result.data)) return null
    const belief = result.data as MemoryRecord
    return { belief, evidence: feedback.byIds(JSON.parse(belief.evidence ?? '[]') as string[]) }
  }
  return { feedback, conclude, keep, explain }
}
