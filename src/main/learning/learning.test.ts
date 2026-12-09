// @vitest-environment node
// Pins #47's limits: one owner event is not a belief, a belief cites stored
// interactions, the gate alone writes it, and correction or forgetting settles it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createMemoryGate, type MemoryRecord, type MemoryResult } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import { concludeFromFeedback, createLearning, type FeedbackEvent } from './learning'

let directory: string
let db: DatabaseHandle
let memory: ReturnType<typeof createMemoryGate>
let learning: ReturnType<typeof createLearning>

const rows = (): number =>
  (db.sqlite.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n
const record = (result: MemoryResult): MemoryRecord => {
  if (!result.ok) throw new Error('expected one memory')
  return result.data as MemoryRecord
}
const target = (proposalId: string) => ({
  action: 'inbox.mark_read',
  itemId: 'welcome',
  proposalId,
})

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-learning-'))
  db = openDatabase(directory)
  memory = createMemoryGate({ database: db, ledger: createModelCallLedger(db) })
  learning = createLearning({ database: db, memory })
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('owner events and agent beliefs', () => {
  it('keeps the event separate from the conclusion and explains it from stored evidence', () => {
    // pins: conflating event and belief, and invented evidence
    const first = learning.feedback.record('accepted', target('p1'))
    const second = learning.feedback.record('accepted', target('p2'))
    expect(
      learning.feedback
        .list()
        .map((event) => event.id)
        .sort(),
    ).toEqual([first.id, second.id].sort())
    expect(rows()).toBe(0)

    const concluded = learning.conclude()
    expect(concluded?.evidence.toSorted()).toEqual([first.id, second.id].toSorted())
    const belief = record(learning.keep(concluded))
    expect(rows()).toBe(1)
    expect(belief.content).toBe(concluded?.statement)
    expect(belief.reason).toBe('generalised from 2 owner decisions')

    const explanation = learning.explain(belief.id)
    expect(explanation?.belief.content).toBe(concluded?.statement)
    expect(explanation?.evidence.map((event) => event.id).toSorted()).toEqual(
      [first.id, second.id].toSorted(),
    )
  })

  it('never forms a belief from one event', () => {
    // pins: overgeneralisation - one accept or dismiss is not a preference
    learning.feedback.record('dismissed', target('p1'))
    expect(learning.conclude()).toBeNull()
    expect(learning.keep()).toMatchObject({ ok: false, error: { code: 'NO_CONCLUSION' } })
    expect(rows()).toBe(0)
  })

  it('keeps mixed repeated feedback mixed instead of turning it into a preference', () => {
    // pins: a fixed rule engine that equates feedback with a permanent preference
    learning.feedback.record('accepted', target('p1'))
    learning.feedback.record('dismissed', target('p2'))
    const concluded = learning.conclude()
    expect(concluded?.statement).toContain('mixed')
    expect(concluded?.statement).toContain('ask before acting')
    expect(concluded?.evidence).toHaveLength(2)
  })

  it('rejects a belief whose evidence does not exist and leaves zero rows', () => {
    // pins: rejected-write and opaque-rejection regressions
    expect(
      learning.keep({
        action: 'inbox.mark_read',
        statement: 'Kanit likes this',
        evidence: ['not-a-stored-event'],
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'UNGROUNDED_EVIDENCE',
        message: expect.stringContaining('not-a-stored-event'),
      },
    })
    expect(rows()).toBe(0)
  })

  it('rejects a correction whose evidence does not exist and leaves the belief unchanged', () => {
    // pins: the gate validates evidence on correction too, with no partial write
    learning.feedback.record('accepted', target('p1'))
    learning.feedback.record('accepted', target('p2'))
    const belief = record(learning.keep())
    expect(
      memory.request({
        op: 'correct',
        actor: 'agent',
        id: belief.id,
        content: 'a different belief',
        reason: 'owner changed it',
        evidence: ['not-a-stored-event'],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNGROUNDED_EVIDENCE' } })
    expect(rows()).toBe(1)
    expect(
      memory.request({ op: 'explain', actor: 'agent', reason: 'unchanged', id: belief.id }),
    ).toMatchObject({ ok: true, data: { content: belief.content, status: 'active' } })
  })

  it('requires a stated reason and only the gate writes', () => {
    // pins: gate-only belief writes with a stated reason
    learning.feedback.record('accepted', target('p1'))
    learning.feedback.record('accepted', target('p2'))
    const concluded = learning.conclude()
    if (!concluded) throw new Error('expected a conclusion')
    expect(
      memory.request({
        op: 'remember',
        actor: 'agent',
        kind: 'belief',
        content: concluded.statement,
        reason: ' ',
        evidence: concluded.evidence,
      }),
    ).toMatchObject({ ok: false, error: { code: 'REASON_REQUIRED' } })
    expect(rows()).toBe(0)
  })

  it('never resurrects a corrected or forgotten belief', () => {
    // pins: stale-belief resurrection
    learning.feedback.record('accepted', target('p1'))
    learning.feedback.record('accepted', target('p2'))
    const concluded = learning.conclude()
    const belief = record(learning.keep(concluded))
    const corrected = record(
      memory.request({
        op: 'correct',
        actor: 'agent',
        id: belief.id,
        content: 'Kanit now wants me to ask first',
        reason: 'Kanit corrected it',
      }),
    )
    expect(learning.keep(concluded)).toMatchObject({ ok: false, error: { code: 'NOT_ACTIVE' } })
    expect(
      memory.request({ op: 'forget', actor: 'agent', id: corrected.id, reason: 'no longer true' }),
    ).toMatchObject({ ok: true })
    const recalled = memory.request({ op: 'recall', actor: 'agent', reason: 'what remains' })
    expect(recalled.ok && Array.isArray(recalled.data) ? recalled.data : []).toHaveLength(0)
  })

  it('treats accepted and dismissed targets as settled for later proposals', () => {
    // pins: dismissed-action repetition and duplicate proposal after acceptance
    const dismissed = learning.feedback.record('dismissed', target('p1'))
    expect(learning.feedback.wasDecided('inbox.mark_read', 'welcome')).toBe(true)
    expect(learning.feedback.wasDecided('inbox.mark_read', 'other')).toBe(false)
    expect(learning.feedback.byIds([dismissed.id])).toEqual([dismissed])
  })
})

describe('conclusion limits', () => {
  const event = (id: string, kind: FeedbackEvent['kind']): FeedbackEvent => ({
    id,
    kind,
    action: 'inbox.mark_read',
    itemId: 'welcome',
    proposalId: id,
    createdAt: new Date(0),
  })
  it('needs repetition and cites every event it used', () => {
    expect(concludeFromFeedback([event('a', 'accepted')])).toBeNull()
    expect(concludeFromFeedback([event('a', 'accepted'), event('b', 'accepted')])).toEqual({
      action: 'inbox.mark_read',
      statement: 'Kanit has accepted inbox.mark_read 2 times; it is a safe default.',
      evidence: ['a', 'b'],
    })
  })
})
