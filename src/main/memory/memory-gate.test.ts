// @vitest-environment node
// Pins the hard limits of ticket #43: the gate is the only reader/writer, every
// request states a reason, a renderer cannot mutate, a settled belief stays
// settled, and a memory model call is in the ledger before it starts.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DATABASE_FILE_NAME, type DatabaseHandle, openDatabase } from '../database/database'
import journal from '../database/migrations/meta/_journal.json'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createMemoryGate, type MemoryRecord, type MemoryResult } from './memory-gate'

let directory: string
let db: DatabaseHandle
let gate: ReturnType<typeof createMemoryGate>

const rows = (): number =>
  (db.sqlite.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n

const record = (result: MemoryResult): MemoryRecord => {
  if (!result.ok) throw new Error('expected one memory')
  return result.data as MemoryRecord
}

const list = (result: MemoryResult): readonly MemoryRecord[] => {
  if (!result.ok) throw new Error('expected a memory list')
  return result.data as readonly MemoryRecord[]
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

const remember = (content: string, reason = 'Kanit said this matters') =>
  gate.request({
    op: 'remember',
    actor: 'agent',
    kind: 'belief',
    content,
    reason,
    evidence: [evidence()],
  })

const correct = (id: string, content: string) =>
  gate.request({ op: 'correct', actor: 'agent', id, content, reason: 'a stated correction' })

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-memory-'))
  db = openDatabase(directory)
  gate = createMemoryGate({ database: db, ledger: createModelCallLedger(db) })
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('memory gate limits', () => {
  it('writes only through the gate and only with a stated reason', () => {
    // pins: ungrounded write - no reason means no row
    expect(
      gate.request({ op: 'remember', actor: 'agent', kind: 'belief', content: 'x', reason: ' ' }),
    ).toMatchObject({ ok: false, error: { code: 'REASON_REQUIRED' } })
    expect(rows()).toBe(0)
    expect(remember('Kanit prefers short answers')).toMatchObject({ ok: true })
    expect(rows()).toBe(1)
  })

  it('refuses every renderer mutation and leaves zero rows', () => {
    // pins: renderer-write bypass - the renderer origin can never mutate
    const base = { actor: 'renderer' as const, reason: 'renderer asked' }
    expect(gate.request({ ...base, op: 'remember', kind: 'belief', content: 'a' })).toMatchObject({
      ok: false,
      error: { code: 'RENDERER_DENIED' },
    })
    expect(gate.request({ ...base, op: 'correct', id: 'missing', content: 'b' })).toMatchObject({
      ok: false,
      error: { code: 'RENDERER_DENIED' },
    })
    expect(gate.request({ ...base, op: 'forget', id: 'missing' })).toMatchObject({
      ok: false,
      error: { code: 'RENDERER_DENIED' },
    })
    expect(rows()).toBe(0)
  })

  it('lets the user origin correct but never create or run an unknown op', () => {
    const saved = record(remember('a belief'))
    const before = rows()
    expect(
      gate.request({ op: 'remember', actor: 'user', kind: 'belief', content: 'x', reason: 'r' }),
    ).toMatchObject({ ok: false, error: { code: 'USER_DENIED' } })
    expect(rows()).toBe(before)
    expect(
      gate.request({ op: 'correct', actor: 'user', id: saved.id, content: 'better', reason: 'r' }),
    ).toMatchObject({ ok: true, data: { content: 'better' } })
    // @ts-expect-error - an op outside the union must fail closed
    expect(gate.request({ op: 'explode', actor: 'user', id: saved.id, reason: 'r' })).toMatchObject(
      {
        ok: false,
        error: { code: 'INVALID_REQUEST' },
      },
    )
  })

  it('rejects a bad proposal with an explainable code and no extra row', () => {
    // pins: rejected write and opaque rejection
    remember('the only belief')
    expect(remember('the only belief')).toMatchObject({
      ok: false,
      error: { code: 'DUPLICATE', message: 'This memory already exists.' },
    })
    expect(
      gate.request({ op: 'remember', actor: 'agent', kind: 'belief', content: '', reason: 'why' }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } })
    expect(rows()).toBe(1)
  })

  it('read and insight operations cannot mutate memory', () => {
    // pins: read-side effects
    const saved = record(remember('a belief worth keeping'))
    const before = db.sqlite.prepare('SELECT * FROM memories').all()
    expect(
      list(gate.request({ op: 'recall', actor: 'agent', reason: 'answer the question' })),
    ).toHaveLength(1)
    expect(
      gate.request({ op: 'explain', actor: 'agent', reason: 'explain it', id: saved.id }),
    ).toMatchObject({ ok: true, data: { reason: 'Kanit said this matters' } })
    expect(db.sqlite.prepare('SELECT * FROM memories').all()).toEqual(before)
  })

  it('reads only through the gate with a stated reason', () => {
    // pins: bypassed and unmotivated reads
    remember('a belief')
    expect(gate.request({ op: 'recall', actor: 'agent', reason: '' })).toMatchObject({
      ok: false,
      error: { code: 'REASON_REQUIRED' },
    })
    expect(
      list(gate.request({ op: 'recall', actor: 'renderer', reason: 'show the memory view' })),
    ).toHaveLength(1)
  })

  it('explains an accepted belief from its stored reason, never an invention', () => {
    // pins: invented explanations
    const saved = record(remember('day 2 builds on day 1', 'it repeated across three days'))
    expect(gate.request({ op: 'explain', actor: 'agent', reason: 'why?', id: saved.id })).toEqual({
      ok: true,
      data: {
        ...saved,
        reason: 'it repeated across three days',
        content: 'day 2 builds on day 1',
      },
    })
  })

  it('never resurrects a corrected or forgotten belief', () => {
    // pins: stale-belief resurrection
    const first = record(remember('the meeting is Tuesday'))
    const corrected = record(
      gate.request({
        op: 'correct',
        actor: 'agent',
        id: first.id,
        content: 'the meeting is Wednesday',
        reason: 'Kanit corrected the day',
      }),
    )
    expect(
      list(gate.request({ op: 'recall', actor: 'agent', reason: 'what do I know' })).map(
        (item) => item.content,
      ),
    ).toEqual(['the meeting is Wednesday'])
    expect(
      gate.request({ op: 'correct', actor: 'agent', id: first.id, content: 'x', reason: 'again' }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_ACTIVE' } })
    expect(remember('the meeting is Tuesday')).toMatchObject({
      ok: false,
      error: { code: 'NOT_ACTIVE' },
    })
    expect(
      gate.request({ op: 'forget', actor: 'agent', id: corrected.id, reason: 'no longer true' }),
    ).toMatchObject({ ok: true })
    expect(
      gate.request({ op: 'forget', actor: 'agent', id: first.id, reason: 'late forget' }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_ACTIVE' } })
    expect(list(gate.request({ op: 'recall', actor: 'agent', reason: 'check' }))).toHaveLength(0)
    expect(
      gate.request({ op: 'explain', actor: 'agent', reason: 'history', id: first.id }),
    ).toMatchObject({ ok: true, data: { status: 'corrected', supersededBy: corrected.id } })
  })

  it('keeps the forget reason so explain can say why it was forgotten', () => {
    // pins: a discarded reason - forgetting must store why, not only that
    const saved = record(remember('a temporary belief'))
    expect(
      gate.request({
        op: 'forget',
        actor: 'agent',
        id: saved.id,
        reason: 'Kanit asked me to forget it',
      }),
    ).toMatchObject({ ok: true })
    expect(
      gate.request({ op: 'explain', actor: 'agent', reason: 'why gone', id: saved.id }),
    ).toMatchObject({
      ok: true,
      data: { status: 'forgotten', reason: 'Kanit asked me to forget it' },
    })
  })

  it('allows correcting back to an earlier value without resurrecting the old row', () => {
    // pins: an over-broad unique index - only an active row owns its content
    const tuesday = record(remember('the meeting is Tuesday'))
    const wednesday = record(
      gate.request({
        op: 'correct',
        actor: 'agent',
        id: tuesday.id,
        content: 'the meeting is Wednesday',
        reason: 'Kanit moved it',
      }),
    )
    const back = record(
      gate.request({
        op: 'correct',
        actor: 'agent',
        id: wednesday.id,
        content: 'the meeting is Tuesday',
        reason: 'Kanit moved it back',
      }),
    )
    expect(back.id).not.toBe(tuesday.id)
    expect(back.status).toBe('active')
    expect(
      gate.request({ op: 'explain', actor: 'agent', reason: 'history', id: tuesday.id }),
    ).toMatchObject({ ok: true, data: { status: 'corrected' } })
    expect(list(gate.request({ op: 'recall', actor: 'agent', reason: 'current plans' }))).toEqual([
      back,
    ])
  })

  it('reports DUPLICATE when remember sees both an active row and its tombstone', () => {
    // pins: oldest-row lookup - a tombstone must not mask the active duplicate
    const first = record(remember('the meeting is Tuesday'))
    const second = record(correct(first.id, 'the meeting is Wednesday'))
    record(correct(second.id, 'the meeting is Tuesday'))
    expect(remember('the meeting is Tuesday')).toMatchObject({
      ok: false,
      error: { code: 'DUPLICATE' },
    })
    expect(rows()).toBe(3)
  })

  it('reports DUPLICATE when a correction collides with an active value that has a tombstone', () => {
    // pins: a partial-index violation surfaced as STORAGE_ERROR instead of DUPLICATE
    const first = record(remember('the office is open'))
    const second = record(correct(first.id, 'the office is closed'))
    record(correct(second.id, 'the office is open'))
    const other = record(remember('an unrelated belief'))
    expect(
      gate.request({
        op: 'correct',
        actor: 'agent',
        id: other.id,
        content: 'the office is open',
        reason: 'a colliding proposal',
      }),
    ).toMatchObject({ ok: false, error: { code: 'DUPLICATE' } })
    expect(rows()).toBe(4)
  })

  it('puts the ledger row first and forwards the request and answer text', async () => {
    // pins: unlogged calls, and text that never reaches the row
    const prompt = 'PROMPT-SENTINEL keep me'
    const answer = 'ANSWER-SENTINEL keep me too'
    const seen = await gate.modelCall(
      'https://model.example/v1/chat',
      async () => {
        const row = db.sqlite
          .prepare("SELECT count(*) AS n FROM model_calls WHERE outcome = 'in_progress'")
          .get() as { n: number }
        expect(row.n).toBe(1)
        return {
          value: answer,
          requestBytes: 321,
          responseBytes: 123,
          responseText: answer,
        }
      },
      prompt,
    )
    expect(seen).toContain('ANSWER-SENTINEL')
    const row = db.sqlite.prepare('SELECT * FROM model_calls').get() as Record<string, unknown>
    expect(row).toMatchObject({
      endpoint: 'https://model.example',
      purpose: 'memory',
      outcome: 'complete',
      request_bytes: 321,
      response_bytes: 123,
      request_text: prompt,
      response_text: answer,
    })
  })

  it('closes the ledger row as an error when the memory call fails', async () => {
    // pins: an unlogged failure
    await expect(
      gate.modelCall('https://model.example/v1/chat', async () => {
        throw new Error('provider down')
      }),
    ).rejects.toThrow('provider down')
    expect(db.sqlite.prepare('SELECT outcome FROM model_calls').get()).toEqual({ outcome: 'error' })
  })
})

describe('memory migration 0006', () => {
  it('applies on a fresh database after 0007', () => {
    const entry = journal.entries.find((item) => item.tag === '0006_memory_gate')
    const receipt = journal.entries.find((item) => item.tag === '0007_wooden_brother_voodoo')
    expect(entry?.when).toBeGreaterThan(receipt?.when ?? Number.POSITIVE_INFINITY)
    expect(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='memories'").get()).toEqual(
      { name: 'memories' },
    )
  })

  it('upgrades an existing database that already recorded 0007', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-memory-upgrade-'))
    const file = join(dir, DATABASE_FILE_NAME)
    const old = new Database(file)
    try {
      old.exec(
        'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
      )
      // A database exactly at 0007: every migration up to 0007 by timestamp.
      // 0006 was appended after 0007, and #50's 0008 is later still, so filtering
      // by tag alone would leave a later migration recorded and make the
      // migrator skip 0006.
      const receipt = journal.entries.find((item) => item.tag === '0007_wooden_brother_voodoo')
      const existing = journal.entries
        .filter((item) => receipt === undefined || item.when <= receipt.when)
        .toSorted((a, b) => a.when - b.when)
      const migrations = join(import.meta.dirname, '..', 'database', 'migrations')
      for (const item of existing) {
        const sql = readFileSync(join(migrations, `${item.tag}.sql`), 'utf8')
        for (const statement of sql.split('--> statement-breakpoint')) {
          if (statement.trim()) old.exec(statement.trim())
        }
        old
          .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
          .run(createHash('sha256').update(sql).digest('hex'), item.when)
      }
      expect(
        old.prepare("SELECT name FROM sqlite_master WHERE name='memories'").get(),
      ).toBeUndefined()
    } finally {
      old.close()
    }
    const upgraded = openDatabase(dir)
    try {
      expect(
        upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='memories'").get(),
      ).toEqual({ name: 'memories' })
      expect(
        upgraded.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get(),
      ).toEqual({ n: journal.entries.length })
    } finally {
      upgraded.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
