import { randomUUID } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { DatabaseHandle } from '../database/database'
import { feedbackEvents, type MemoryRow, memories } from '../database/schema'
import type { ModelCallLedger } from '../model/model-call-ledger'

export type MemoryKind = 'belief' | 'fact' | 'preference' | 'skill'
/**
 * Who asks. The agent may create, correct and forget; the renderer may only
 * read; the user (the owner acting in the app) may only correct or forget.
 */
export type MemoryActor = 'agent' | 'renderer' | 'user'

type Base = {
  readonly actor: MemoryActor
  readonly reason: string
  /** Stored feedback ids a belief was generalised from; validated, never invented. */
  readonly evidence?: readonly string[] | undefined
}

export type MemoryRequest =
  | (Base & { readonly op: 'remember'; readonly kind: MemoryKind; readonly content: string })
  | (Base & { readonly op: 'correct'; readonly id: string; readonly content: string })
  | (Base & { readonly op: 'forget'; readonly id: string })
  | (Base & { readonly op: 'recall'; readonly query?: string; readonly kind?: MemoryKind })
  | (Base & { readonly op: 'explain'; readonly id: string })

export type MemoryRecord = MemoryRow

export type MemoryResult =
  | { readonly ok: true; readonly data: MemoryRecord | readonly MemoryRecord[] }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

const failure = (code: string, message: string): MemoryResult => ({
  ok: false,
  error: { code, message },
})

const bounded = (value: string, max: number): string | null => {
  const text = value.trim()
  return text.length > 0 && text.length <= max ? text : null
}

/** Distinct ids as JSON, or null: an empty list is no evidence, not an empty claim. */
const evidenceJson = (evidence: readonly string[] | undefined): string | null =>
  evidence && evidence.length > 0 ? JSON.stringify([...new Set(evidence)]) : null

const storedEvidence = (value: string | null): readonly string[] => {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** The sole memory reader and writer: stated reasons, origin-scoped writes, settled tombstones. */
export const createMemoryGate = ({
  database,
  ledger,
}: {
  readonly database: DatabaseHandle
  readonly ledger: ModelCallLedger
}) => {
  const { orm, sqlite } = database
  const find = (id: string): MemoryRecord | undefined =>
    orm.select().from(memories).where(eq(memories.id, id)).get()
  // 'active' sorts first alphabetically, so a tombstone never masks a live row.
  const byContent = (text: string): MemoryRecord | undefined =>
    orm.select().from(memories).where(eq(memories.content, text)).orderBy(memories.status).get()
  const recall = (query?: string, kind?: MemoryKind): readonly MemoryRecord[] =>
    orm
      .select()
      .from(memories)
      .where(
        and(
          eq(memories.status, 'active'),
          sql`${memories.content} LIKE ${`%${(query ?? '').replace(/[!%_]/g, '!$&')}%`} ESCAPE '!'`,
          kind ? eq(memories.kind, kind) : undefined,
        ),
      )
      .orderBy(desc(memories.updatedAt))
      .limit(50)
      .all()
  const insert = (row: typeof memories.$inferInsert): MemoryRecord => {
    orm.insert(memories).values(row).run()
    return find(row.id) as MemoryRecord
  }
  /** The first cited id with no stored interaction; evidence must exist, never be asserted. */
  const missingEvidence = (evidence: readonly string[]): string | undefined =>
    evidence.find(
      (id) =>
        orm
          .select({ id: feedbackEvents.id })
          .from(feedbackEvents)
          .where(eq(feedbackEvents.id, id))
          .get() === undefined,
    )
  const store = (
    kind: string,
    text: string,
    reason: string,
    now: number,
    evidence: readonly string[] | undefined,
  ): MemoryRecord =>
    insert({
      id: randomUUID(),
      kind,
      content: text,
      reason,
      evidence: evidenceJson(evidence),
      status: 'active',
      supersededBy: null,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
  const mutate = (run: () => MemoryResult): MemoryResult => {
    try {
      return sqlite.transaction(run)()
    } catch {
      return failure('STORAGE_ERROR', 'Memory could not be changed.')
    }
  }
  const remember = (
    kind: MemoryKind,
    text: string,
    reason: string,
    now: number,
    evidence: readonly string[] | undefined,
  ): MemoryResult =>
    mutate(() => {
      if (kind === 'belief' && (evidence ?? []).length === 0)
        return failure('EVIDENCE_REQUIRED', 'A belief must cite stored evidence.')
      const missing = missingEvidence(evidence ?? [])
      if (missing) return failure('UNGROUNDED_EVIDENCE', `No stored interaction has id ${missing}.`)
      const existing = byContent(text)
      if (existing)
        return existing.status === 'active'
          ? failure('DUPLICATE', 'This memory already exists.')
          : failure('NOT_ACTIVE', 'A corrected or forgotten memory is never restored.')
      return { ok: true, data: store(kind, text, reason, now, evidence) }
    })
  const correct = (
    id: string,
    text: string,
    reason: string,
    now: number,
    evidence: readonly string[] | undefined,
  ): MemoryResult =>
    mutate(() => {
      const target = find(id)
      if (!target) return failure('NOT_FOUND', 'That memory does not exist.')
      if (target.status !== 'active')
        return failure('NOT_ACTIVE', 'Only an active memory can be corrected.')
      if (byContent(text)?.status === 'active')
        return failure('DUPLICATE', 'This memory already exists.')
      const cited = evidence ?? storedEvidence(target.evidence)
      if (target.kind === 'belief' && cited.length === 0)
        return failure('EVIDENCE_REQUIRED', 'A belief must cite stored evidence.')
      const missing = missingEvidence(cited)
      if (missing) return failure('UNGROUNDED_EVIDENCE', `No stored interaction has id ${missing}.`)
      const saved = store(target.kind, text, reason, now, cited)
      const changed = orm
        .update(memories)
        .set({ status: 'corrected', supersededBy: saved.id, updatedAt: new Date(now) })
        .where(and(eq(memories.id, id), eq(memories.status, 'active')))
        .run().changes
      if (changed !== 1) throw new Error('memory changed underneath the gate')
      return { ok: true, data: saved }
    })
  const forget = (id: string, reason: string, now: number): MemoryResult =>
    mutate(() => {
      const changed = orm
        .update(memories)
        .set({ status: 'forgotten', reason, updatedAt: new Date(now) })
        .where(and(eq(memories.id, id), eq(memories.status, 'active')))
        .run().changes
      if (changed === 1) return { ok: true, data: find(id) as MemoryRecord }
      return find(id)
        ? failure('NOT_ACTIVE', 'Only an active memory can be forgotten.')
        : failure('NOT_FOUND', 'That memory does not exist.')
    })
  const request = (input: MemoryRequest): MemoryResult => {
    const reason = bounded(input.reason, 500)
    if (!reason) return failure('REASON_REQUIRED', 'Memory needs a stated reason.')
    if (input.op === 'recall') return { ok: true, data: recall(input.query?.trim(), input.kind) }
    if (input.op === 'explain') {
      const row = find(input.id)
      return row ? { ok: true, data: row } : failure('NOT_FOUND', 'That memory does not exist.')
    }
    if (input.actor === 'renderer')
      return failure('RENDERER_DENIED', 'The renderer may not change memory.')
    if (input.actor === 'user' && input.op === 'remember')
      return failure('USER_DENIED', 'The user origin may only correct or forget memory.')
    const now = Date.now()
    if (input.op === 'forget') return forget(input.id, reason, now)
    if (input.op === 'remember') {
      const text = bounded(input.content, 2000)
      if (!text) return failure('INVALID_REQUEST', 'Memory content must be 1-2000 characters.')
      return remember(input.kind, text, reason, now, input.evidence)
    }
    if (input.op === 'correct') {
      const text = bounded(input.content, 2000)
      if (!text) return failure('INVALID_REQUEST', 'Memory content must be 1-2000 characters.')
      return correct(input.id, text, reason, now, input.evidence)
    }
    return failure('INVALID_REQUEST', 'Unknown memory operation.')
  }
  /**
   * Ledger row first; the key, headers and URL credentials never reach it.
   * The caller passes the request text up front and the answer text with the
   * counts, so the row carries both when the call settles.
   */
  const modelCall = async <T>(
    endpoint: string,
    call: () => Promise<{
      value: T
      requestBytes: number
      responseBytes: number
      responseText?: string
    }>,
    requestText?: string,
  ): Promise<T> => {
    const finish = ledger.begin(endpoint, 'memory', undefined, { requestText })
    try {
      const result = await call()
      finish('complete', {
        requestBytes: result.requestBytes,
        responseBytes: result.responseBytes,
        responseText: result.responseText,
      })
      return result.value
    } catch (error) {
      finish('error')
      throw error
    }
  }
  return { request, modelCall }
}

export type MemoryGate = ReturnType<typeof createMemoryGate>
