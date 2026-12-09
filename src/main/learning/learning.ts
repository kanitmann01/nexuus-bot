import { randomUUID } from 'node:crypto'
import { desc, inArray } from 'drizzle-orm'
import { z } from 'zod'
import type { DatabaseHandle } from '../database/database'
import { type FeedbackEventRow, feedbackEvents } from '../database/schema'
import type { MemoryGate, MemoryRecord, MemoryResult } from '../memory/memory-gate'

/** What Kanit did with a proposal. The event is stored; a belief is the agent's own conclusion. */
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

/** A belief the model wrote itself, with its own stated reason and cited ids. */
export interface BeliefProposal {
  readonly statement: string
  readonly reason: string
  readonly evidence: readonly string[]
}

const evidenceIdSchema = z.string().min(1).max(64)
const citedEvidenceSchema = z.array(evidenceIdSchema).min(1).max(50)
const storedEvidenceSchema = z.array(evidenceIdSchema).max(50)

const toolRequestSchema = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('feedback-list') }),
  z.strictObject({ tool: z.literal('explain'), id: z.string().min(1).max(64) }),
  z.strictObject({
    tool: z.literal('keep-belief'),
    statement: z.string().trim().min(1).max(2000),
    reason: z.string().trim().min(1).max(500),
    evidence: citedEvidenceSchema,
  }),
])

export type ToolRequest = z.infer<typeof toolRequestSchema>

export const TOOL_FENCE = '```nexuus-tool'
const TOOL_OPENER_SOURCE = `(?:^|\\n)${TOOL_FENCE}\\r?\\n`
const TOOL_OPENER = new RegExp(TOOL_OPENER_SOURCE, 'g')
const TOOL_BLOCK = new RegExp(`${TOOL_OPENER_SOURCE}([\\s\\S]*?)\\r?\\n\`\`\``, 'g')
const MAX_TOOL_BLOCK_BYTES = 4096

/** Where the tool opener starts, honouring that the stream may begin mid-line. */
export const findToolOpener = (text: string, startsAtLineStart: boolean): number | null => {
  for (const match of text.matchAll(TOOL_OPENER)) {
    if (match.index === 0 && !startsAtLineStart) continue
    return match.index + (match[0].startsWith('\n') ? 1 : 0)
  }
  return null
}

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

/**
 * Reads one model-authored tool block at the end of an answer. The text is
 * untrusted data: exactly one complete block, bounded, with a known tool and
 * strict fields; anything else is no request.
 */
export const parseToolRequest = (text: string): ToolRequest | null => {
  const blocks = [...text.matchAll(TOOL_BLOCK)]
  if (blocks.length !== 1) return null
  const block = blocks[0]
  if (!block) return null
  const end = (block.index ?? 0) + block[0].length
  if (text.slice(end).trim() !== '') return null
  const body = block[1] ?? ''
  if (new TextEncoder().encode(body).length > MAX_TOOL_BLOCK_BYTES) return null
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return null
  }
  const parsed = toolRequestSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

const readEvidence = (value: string | null): string[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(value ?? '[]')
  } catch {
    return []
  }
  const ids = storedEvidenceSchema.safeParse(parsed)
  return ids.success ? ids.data : []
}

/** The agent's tools, each backed by the one memory gate: it chooses when to call them. */
export const createLearning = ({
  database,
  memory,
}: {
  readonly database: DatabaseHandle
  readonly memory: MemoryGate
}) => {
  const feedback = createFeedbackLedger({ database })
  const keep = (belief: BeliefProposal): MemoryResult =>
    memory.request({
      op: 'remember',
      actor: 'agent',
      kind: 'belief',
      content: belief.statement,
      reason: belief.reason,
      evidence: belief.evidence,
    })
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
    return { belief, evidence: feedback.byIds(readEvidence(belief.evidence)) }
  }
  return { feedback, list: feedback.list, keep, explain }
}
