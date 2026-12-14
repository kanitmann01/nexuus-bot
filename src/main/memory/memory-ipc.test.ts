// @vitest-environment node
// Pins the #45 limits: the sender is trusted first, the payload can never name
// an actor or a reason, reads stay reads, and correction/forgetting go through
// the #43 gate as the user origin on exactly the named record.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import {
  handleMemoryRequest,
  MEMORY_CORRECTION_REASON,
  MEMORY_FORGET_REASON,
  MEMORY_VIEW_REASON,
  type MemoryOp,
} from '../ipc'
import {
  createMemoryGate,
  type MemoryGate,
  type MemoryRecord,
  type MemoryRequest,
  type MemoryResult,
} from './memory-gate'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const targets = { appFileUrl: APP_URL, devServerUrl: undefined }
const OTHER = '00000000-0000-4000-8000-000000000046'
let dir: string
let db: DatabaseHandle
let gate: MemoryGate
let memory: MemoryGate
let seen: MemoryRequest[]

const rows = (): number =>
  (db.sqlite.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n
const record = (result: MemoryResult): MemoryRecord => {
  if (!result.ok) throw new Error('expected one memory')
  return result.data as MemoryRecord
}
let eventSeq = 0
const evidence = (): string => {
  const id = `event-${++eventSeq}`
  db.sqlite
    .prepare(
      'INSERT INTO feedback_events (id, kind, action, item_id, proposal_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, 'accepted', 'inbox.mark_read', 'welcome', id, Date.now())
  return id
}
const remember = (content: string): MemoryRecord =>
  record(
    gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'belief',
      content,
      reason: 'he said so',
      evidence: [evidence()],
    }),
  )
const explain = (id: string): MemoryRecord =>
  record(gate.request({ op: 'explain', actor: 'agent', reason: 'history', id }))
const call = (op: MemoryOp, payload: unknown) =>
  handleMemoryRequest({ senderUrl: APP_URL, payload, navigationTargets: targets, memory, op })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nexuus-memory-ipc-'))
  db = openDatabase(dir)
  gate = createMemoryGate({ database: db })
  seen = []
  memory = {
    request: (input) => {
      seen.push(input)
      return gate.request(input)
    },
  }
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('memory read IPC', () => {
  it('rejects a foreign sender before reading memory', () => {
    // pins: an untrusted origin reaching memory
    expect(
      handleMemoryRequest({
        senderUrl: 'https://evil.example',
        payload: {},
        navigationTargets: targets,
        memory,
        op: 'list',
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    expect(seen).toHaveLength(0)
  })

  it('reads through the gate with a main-owned actor and reason, and never writes', () => {
    // pins: bypassed reads, unmotivated reads and read-side effects
    remember('the meeting is Tuesday')
    const before = db.sqlite.prepare('SELECT * FROM memories').all()
    expect(call('list', { query: 'meeting' })).toMatchObject({
      ok: true,
      data: [{ content: 'the meeting is Tuesday', status: 'active' }],
    })
    expect(seen).toEqual([
      { op: 'recall', actor: 'renderer', reason: MEMORY_VIEW_REASON, query: 'meeting' },
    ])
    expect(db.sqlite.prepare('SELECT * FROM memories').all()).toEqual(before)
  })

  it('returns the stored reason through memory:list and strips evidence', () => {
    const evidenceId = evidence()
    const saved = record(
      gate.request({
        op: 'remember',
        actor: 'agent',
        kind: 'belief',
        content: 'the meeting is Tuesday',
        reason: 'he said so',
        evidence: [evidenceId],
      }),
    )
    const result = call('list', {})
    expect(result).toMatchObject({
      ok: true,
      data: [
        { id: saved.id, content: 'the meeting is Tuesday', reason: 'he said so', status: 'active' },
      ],
    })
    if (!result.ok || !Array.isArray(result.data)) throw new Error('expected a memory list')
    expect(result.data[0]).not.toHaveProperty('evidence')
    expect(JSON.stringify(result)).not.toContain(evidenceId)
  })

  it('rejects a read payload that tries to widen the operation', () => {
    // pins: a payload choosing a mutation through the read channel
    expect(call('list', { op: 'forget', id: OTHER })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(seen).toHaveLength(0)
  })
})

describe('memory correction and forgetting IPC', () => {
  it.each(['correct', 'forget'] as const)(
    'rejects a %s payload that names an actor or a reason',
    (op) => {
      // pins: caller-set actor - main, not the payload, decides authority
      const saved = remember('a belief')
      const payload =
        op === 'correct'
          ? { id: saved.id, content: 'a new belief', actor: 'agent', reason: 'renderer says so' }
          : { id: saved.id, actor: 'renderer', reason: 'renderer says so' }
      expect(call(op, payload)).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
      expect(seen).toHaveLength(0)
      expect(rows()).toBe(1)
      expect(explain(saved.id)).toMatchObject({ status: 'active', content: 'a belief' })
    },
  )

  it('corrects exactly the named record through the gate', () => {
    // pins: direct write, wrong record, and a renderer-chosen actor
    const first = remember('the meeting is Tuesday')
    const second = remember('the office is open')
    expect(call('correct', { id: first.id, content: 'the meeting is Wednesday' })).toMatchObject({
      ok: true,
      data: { content: 'the meeting is Wednesday', status: 'active' },
    })
    expect(seen.at(-1)).toMatchObject({
      op: 'correct',
      actor: 'user',
      reason: MEMORY_CORRECTION_REASON,
      id: first.id,
      content: 'the meeting is Wednesday',
    })
    expect(explain(first.id)).toMatchObject({ status: 'corrected' })
    expect(explain(second.id)).toMatchObject({ status: 'active', content: 'the office is open' })
  })

  it('forgets exactly the named record through the gate', () => {
    // pins: wrong record and a renderer-chosen actor on forgetting
    const first = remember('the meeting is Tuesday')
    const second = remember('the office is open')
    expect(call('forget', { id: first.id })).toMatchObject({
      ok: true,
      data: { id: first.id, status: 'forgotten' },
    })
    expect(seen.at(-1)).toMatchObject({
      op: 'forget',
      actor: 'user',
      reason: MEMORY_FORGET_REASON,
      id: first.id,
    })
    expect(explain(second.id)).toMatchObject({ status: 'active' })
  })

  it('leaves zero rows changed when the gate rejects, and explains why', () => {
    // pins: a handler writing around a rejected gate proposal and an opaque rejection
    remember('the only belief')
    const before = db.sqlite.prepare('SELECT * FROM memories').all()
    expect(call('correct', { id: OTHER, content: 'invented' })).toMatchObject({
      ok: false,
      error: { code: 'MEMORY_NOT_FOUND', message: 'That memory does not exist.' },
    })
    expect(db.sqlite.prepare('SELECT * FROM memories').all()).toEqual(before)
  })

  it('maps the other gate rejections to typed codes', () => {
    // pins: an opaque INTERNAL for a duplicate, a settled row or missing memory
    const first = remember('a belief')
    const second = remember('another belief')
    expect(call('correct', { id: first.id, content: 'another belief' })).toMatchObject({
      ok: false,
      error: { code: 'MEMORY_DUPLICATE' },
    })
    gate.request({ op: 'forget', actor: 'agent', id: first.id, reason: 'gone' })
    expect(call('forget', { id: first.id })).toMatchObject({
      ok: false,
      error: { code: 'MEMORY_NOT_ACTIVE' },
    })
    expect(
      handleMemoryRequest({
        senderUrl: APP_URL,
        payload: { id: second.id },
        navigationTargets: targets,
        op: 'forget',
      }),
    ).toMatchObject({ ok: false, error: { code: 'MEMORY_UNAVAILABLE' } })
  })
})
