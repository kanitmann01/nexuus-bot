import { randomUUID } from 'node:crypto'
import { desc, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { commitmentTextSchema } from '../../shared/commitment'
import type { DatabaseHandle } from '../database/database'
import { DECISION_TARGET } from '../database/feedback-target'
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
  z.strictObject({ tool: z.literal('reflect') }),
  z.strictObject({
    tool: z.literal('keep-skill'),
    name: z.string().trim().min(1).max(80),
    steps: z.string().trim().min(1).max(1800),
    reason: z.string().trim().min(1).max(500),
  }),
  z.strictObject({ tool: z.literal('use-skill'), id: z.string().min(1).max(64) }),
  z.strictObject({ tool: z.literal('commitment-list') }),
  z.strictObject({
    tool: z.literal('commitment-propose'),
    proposal: z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('add'), text: commitmentTextSchema }),
      z.strictObject({ action: z.enum(['complete', 'dismiss']), id: z.string().uuid() }),
    ]),
  }),
  z.strictObject({
    tool: z.literal('read-store'),
    read: z.discriminatedUnion('store', [
      z.strictObject({ store: z.literal('inbox'), unreadOnly: z.boolean().optional() }),
      z.strictObject({ store: z.literal('mail') }),
      z.strictObject({ store: z.literal('workbook') }),
      z.strictObject({ store: z.literal('calendar') }),
    ]),
  }),
  z.strictObject({
    tool: z.literal('edit-skill'),
    id: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(80),
    steps: z.string().trim().min(1).max(1800),
    reason: z.string().trim().min(1).max(500),
  }),
  z.strictObject({
    tool: z.literal('forget-skill'),
    id: z.string().min(1).max(64),
    reason: z.string().trim().min(1).max(500),
  }),
])

export type ToolRequest = z.infer<typeof toolRequestSchema>

/** Reflection is bounded: a fixed number of one-line entries, each clipped. */
export const MAX_REFLECTION_ENTRIES = 12
export const MAX_REFLECTION_ENTRY_CHARS = 200
export const MAX_REFLECTION_CHARS =
  MAX_REFLECTION_ENTRIES * MAX_REFLECTION_ENTRY_CHARS + (MAX_REFLECTION_ENTRIES - 1)

/** One bounded line, cut by code point so a multi-byte character is never split. */
const oneLine = (value: string, max: number): string => {
  const points = Array.from(value.replace(/\s+/gu, ' ').trim())
  return points.length <= max ? points.join('') : `${points.slice(0, max - 1).join('')}…`
}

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
  // These reads can feed a model. Do not materialize a legacy raw target
  // even transiently in the feedback list or in cited evidence.
  const visible = () =>
    orm
      .select({
        id: feedbackEvents.id,
        kind: feedbackEvents.kind,
        action: feedbackEvents.action,
        itemId: sql<string>`${sql.raw(DECISION_TARGET)}`,
        proposalId: feedbackEvents.proposalId,
        createdAt: feedbackEvents.createdAt,
      })
      .from(feedbackEvents)
  const list = (): FeedbackEvent[] =>
    visible().orderBy(desc(feedbackEvents.createdAt), desc(feedbackEvents.id)).all().map(toEvent)
  const byIds = (ids: readonly string[]): FeedbackEvent[] =>
    ids.length === 0
      ? []
      : visible()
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
  /** Reads what I already learned through the gate; it never invents an entry. */
  const reflect = (): string => {
    const readKind = (kind: 'belief' | 'skill'): readonly MemoryRecord[] => {
      const result = memory.request({
        op: 'recall',
        actor: 'agent',
        reason: 'reflect on what I learned',
        kind,
      })
      return result.ok && Array.isArray(result.data) ? result.data : []
    }
    // Per kind before slicing: many facts or preferences cannot push skills out.
    const beliefs = readKind('belief')
    const skills = readKind('skill')
    const half = MAX_REFLECTION_ENTRIES / 2
    // Each kind gets half, and one kind's unused slots go to the other.
    const beliefCap = Math.min(beliefs.length, half + Math.max(0, half - skills.length))
    const skillCap = Math.min(skills.length, MAX_REFLECTION_ENTRIES - beliefCap)
    const lines = [
      ...beliefs
        .slice(0, beliefCap)
        .map((row) => `belief ${row.id}: ${row.content} (why: ${row.reason})`),
      ...skills
        .slice(0, skillCap)
        .map((row) => `skill ${row.id}: ${row.content.split('\n')[0] ?? ''} (why: ${row.reason})`),
    ]
    if (lines.length === 0) return 'No stored beliefs or skills yet.'
    return lines.map((line) => oneLine(line, MAX_REFLECTION_ENTRY_CHARS)).join('\n')
  }
  /** A skill is agent-authored text stored by the same gate, never a wider tool set. */
  const keepSkill = (skill: {
    readonly name: string
    readonly steps: string
    readonly reason: string
  }): MemoryResult =>
    memory.request({
      op: 'remember',
      actor: 'agent',
      kind: 'skill',
      content: `${skill.name}\n${skill.steps}`,
      reason: skill.reason,
    })
  const readSkill = (id: string): MemoryRecord | null => {
    const result = memory.request({
      op: 'explain',
      actor: 'agent',
      reason: 'read a skill I wrote',
      id,
    })
    if (!result.ok || Array.isArray(result.data)) return null
    const skill = result.data as MemoryRecord
    return skill.kind === 'skill' && skill.status === 'active' ? skill : null
  }
  const notASkill = (): MemoryResult => ({
    ok: false,
    error: { code: 'NOT_A_SKILL', message: 'That id is not an active skill.' },
  })
  /** Replaces one skill I wrote: the gate supersedes the old row and keeps its history. */
  const editSkill = (skill: {
    readonly id: string
    readonly name: string
    readonly steps: string
    readonly reason: string
  }): MemoryResult => {
    const target = readSkill(skill.id)
    if (!target) return notASkill()
    return memory.request({
      op: 'correct',
      actor: 'agent',
      id: target.id,
      content: `${skill.name}\n${skill.steps}`,
      reason: skill.reason,
    })
  }
  /** Forgets one skill I wrote; its tombstone keeps the stated reason. */
  const forgetSkill = (skill: { readonly id: string; readonly reason: string }): MemoryResult => {
    const target = readSkill(skill.id)
    if (!target) return notASkill()
    return memory.request({ op: 'forget', actor: 'agent', id: target.id, reason: skill.reason })
  }
  return {
    feedback,
    list: feedback.list,
    keep,
    explain,
    reflect,
    keepSkill,
    readSkill,
    editSkill,
    forgetSkill,
  }
}
