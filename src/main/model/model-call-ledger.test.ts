// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import {
  appendBounded,
  clearFinished,
  createModelCallLedger,
  detail,
  LEDGER_RETENTION_ROWS,
  list,
  MAX_TEXT_BYTES,
} from './model-call-ledger'

let directory: string
let database: DatabaseHandle
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'model-call-ledger-'))
  database = openDatabase(directory)
})
afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

const count = (): number =>
  (database.sqlite.prepare('SELECT count(*) AS n FROM model_calls').get() as { n: number }).n

describe('the model-call ledger', () => {
  it('lists the call when it starts and its update when it finishes', () => {
    const ledger = createModelCallLedger(database)
    const finish = ledger.begin('https://user:pw@example.test/v1?token=secret', 'ask', 'call-1')

    expect(list(database)).toMatchObject([
      {
        id: 'call-1',
        endpoint: 'https://example.test',
        purpose: 'ask',
        outcome: 'in_progress',
        durationMs: null,
      },
    ])

    finish('complete', { requestBytes: 10, responseBytes: 4 })

    const [row] = list(database) as Record<string, unknown>[]
    expect(row).toMatchObject({
      id: 'call-1',
      outcome: 'complete',
      requestBytes: 10,
      responseBytes: 4,
    })
    expect(row?.durationMs).toEqual(expect.any(Number))
    expect(JSON.stringify(row)).not.toContain('secret')
  })

  it('ignores a second finish so one call records one outcome', () => {
    const ledger = createModelCallLedger(database)
    const finish = ledger.begin('https://example.test', 'brief', 'call-2')
    finish('complete', { requestBytes: 1, responseBytes: 2 })
    finish('error', { requestBytes: 99, responseBytes: 99 })
    expect(list(database)).toMatchObject([
      { id: 'call-2', outcome: 'complete', requestBytes: 1, responseBytes: 2 },
    ])
  })

  it('marks a call left in progress by a previous run as interrupted after a relaunch', () => {
    database.sqlite
      .prepare(
        `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome)
         VALUES (?, ?, ?, ?, NULL, ?)`,
      )
      .run('stale', 'https://example.test', Date.now() - 500, 'ask', 'in_progress')

    // A new ledger is built once per launch, before any call of this run.
    createModelCallLedger(database)

    expect(list(database)).toMatchObject([
      { id: 'stale', outcome: 'interrupted', durationMs: null },
    ])
  })

  it('leaves a call that already finished untouched at startup', () => {
    const ledger = createModelCallLedger(database)
    const finish = ledger.begin('https://example.test', 'ask', 'done')
    finish('complete', { requestBytes: 3, responseBytes: 4 })
    const before = list(database)

    createModelCallLedger(database)

    expect(list(database)).toEqual(before)
    expect(list(database)).toMatchObject([{ id: 'done', outcome: 'complete', requestBytes: 3 }])
  })

  // pins: the request text rides the INSERT that precedes egress, not the finish update
  it('keeps the request text on the row while the call is still in progress', () => {
    const ledger = createModelCallLedger(database)
    ledger.begin('https://example.test', 'ask', 'call-3', { requestText: '{"messages":["hi"]}' })

    expect(detail(database, 'call-3')).toMatchObject({
      requestText: '{"messages":["hi"]}',
      responseText: null,
      requestTruncated: false,
      responseTruncated: false,
    })
    // The list stays metadata only, so a page never carries the text.
    expect(list(database)[0]).not.toHaveProperty('requestText')
  })

  // pins: text is cut at the cap on a code point boundary, flagged, with true byte totals
  it('cuts text at the byte cap without splitting a character and flags the cut', () => {
    const ledger = createModelCallLedger(database)
    const huge = '🙂'.repeat(MAX_TEXT_BYTES)
    const finish = ledger.begin('https://example.test', 'ask', 'call-4', { requestText: huge })
    finish('complete', {
      requestBytes: Buffer.byteLength(huge),
      responseBytes: Buffer.byteLength(huge),
      responseText: huge,
    })

    const kept = '🙂'.repeat(MAX_TEXT_BYTES / 4)
    const row = detail(database, 'call-4')
    expect(row).toMatchObject({
      requestText: kept,
      responseText: kept,
      requestTruncated: true,
      responseTruncated: true,
    })
    expect(Buffer.byteLength(row?.requestText ?? '')).toBe(MAX_TEXT_BYTES)
    expect(list(database)).toMatchObject([
      { requestBytes: Buffer.byteLength(huge), responseBytes: Buffer.byteLength(huge) },
    ])
  })

  // pins: a failed call never keeps a partial answer as if it were the answer
  it('keeps no response text for a failed call', () => {
    const ledger = createModelCallLedger(database)
    const finish = ledger.begin('https://example.test', 'ask', 'call-5', { requestText: 'q' })
    finish('error', { requestBytes: 1, responseBytes: 5, responseText: 'partial' })

    expect(detail(database, 'call-5')).toMatchObject({
      requestText: 'q',
      responseText: null,
      responseTruncated: false,
    })
  })

  // pins: retention keeps up to 500 finished rows plus the call that just finished and any running row
  it('keeps the newest 500 calls and removes the oldest', () => {
    const insert = database.sqlite.prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome, request_bytes, response_bytes, request_text)
       VALUES (?, 'https://example.test', ?, 'ask', 1, 'complete', 1, 1, ?)`,
    )
    for (let index = 0; index < LEDGER_RETENTION_ROWS + 5; index += 1) {
      insert.run(`old-${index}`, index + 1, `text-${index}`)
    }

    const ledger = createModelCallLedger(database)

    expect(count()).toBe(LEDGER_RETENTION_ROWS)
    expect(detail(database, 'old-4')).toBeUndefined()
    expect(detail(database, 'old-5')).toMatchObject({ requestText: 'text-5' })

    ledger.begin('https://example.test', 'ask', 'newest', { requestText: 'fresh' })('complete', {
      requestBytes: 1,
      responseBytes: 1,
    })

    expect(count()).toBe(LEDGER_RETENTION_ROWS)
    expect(detail(database, 'old-5')).toBeUndefined()
    expect(detail(database, 'newest')).toMatchObject({ requestText: 'fresh' })
  })

  // pins: a running call does not count against the 500 kept finished calls
  it('keeps 500 finished calls when a running call is among the newest', () => {
    const ledger = createModelCallLedger(database)
    const insert = database.sqlite.prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome)
       VALUES (?, 'https://example.test', ?, 'ask', 1, 'complete')`,
    )
    for (let index = 0; index < LEDGER_RETENTION_ROWS; index += 1) {
      insert.run(`done-${index}`, index + 1)
    }
    database.sqlite
      .prepare(
        `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome)
         VALUES ('running', 'https://example.test', 250, 'ask', 'in_progress')`,
      )
      .run()

    // One more finished call prunes; the running row must not displace a finished one.
    ledger.begin(
      'https://example.test',
      'ask',
      'newest',
    )('complete', {
      requestBytes: 1,
      responseBytes: 1,
    })

    expect(
      database.sqlite
        .prepare("SELECT count(*) AS n FROM model_calls WHERE outcome <> 'in_progress'")
        .get(),
    ).toEqual({ n: LEDGER_RETENTION_ROWS })
    expect(
      database.sqlite.prepare("SELECT outcome FROM model_calls WHERE id = 'running'").get(),
    ).toEqual({ outcome: 'in_progress' })
    expect(detail(database, 'done-0')).toBeUndefined()
    expect(detail(database, 'done-1')).toBeDefined()
  })

  // pins: a call that started before 500 newer ones survives its own prune
  it('never prunes the call that just finished', () => {
    const ledger = createModelCallLedger(database)
    const finish = ledger.begin('https://example.test', 'ask', 'long-running', {
      requestText: 'kept request',
    })
    const insert = database.sqlite.prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome)
       VALUES (?, 'https://example.test', ?, 'ask', 1, 'complete')`,
    )
    const started = Date.now()
    for (let index = 0; index < LEDGER_RETENTION_ROWS; index += 1) {
      insert.run(`newer-${index}`, started + 1 + index)
    }

    finish('complete', { requestBytes: 1, responseBytes: 1, responseText: 'kept answer' })

    expect(detail(database, 'long-running')).toMatchObject({
      requestText: 'kept request',
      responseText: 'kept answer',
    })
    expect(
      database.sqlite
        .prepare("SELECT count(*) AS n FROM model_calls WHERE outcome <> 'in_progress'")
        .get(),
    ).toEqual({ n: LEDGER_RETENTION_ROWS + 1 })
  })

  // pins: a started_at tie keeps the newest inserted row, not an arbitrary id
  it('breaks a started_at tie by insertion order', () => {
    const insert = database.sqlite.prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome)
       VALUES (?, 'https://example.test', 1, 'ask', 'complete')`,
    )
    // Ids descend as they are inserted, so an id DESC tie-break would keep the oldest.
    for (let index = 0; index <= LEDGER_RETENTION_ROWS; index += 1) {
      insert.run(`id-${String(LEDGER_RETENTION_ROWS - index).padStart(3, '0')}`)
    }

    createModelCallLedger(database)

    expect(detail(database, `id-${String(LEDGER_RETENTION_ROWS).padStart(3, '0')}`)).toBeUndefined()
    expect(detail(database, 'id-000')).toBeDefined()
  })

  // pins: the list shows the same "newer" row that retention keeps on a started_at tie
  it('lists a started_at tie newest inserted first', () => {
    const insert = database.sqlite.prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome)
       VALUES (?, 'https://example.test', 1, 'ask', 'complete')`,
    )
    insert.run('id-z')
    insert.run('id-a')

    expect((list(database) as { id: string }[]).map((row) => row.id)).toEqual(['id-a', 'id-z'])
  })

  // pins: the startup sweep changes the outcome but never the stored text
  it('marks a stale call interrupted and preserves its stored text', () => {
    database.sqlite
      .prepare(
        `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome, request_text)
         VALUES ('stale-text', 'https://example.test', ?, 'ask', NULL, 'in_progress', 'kept')`,
      )
      .run(Date.now() - 500)

    createModelCallLedger(database)

    expect(list(database)).toMatchObject([{ id: 'stale-text', outcome: 'interrupted' }])
    expect(detail(database, 'stale-text')).toMatchObject({
      requestText: 'kept',
      responseText: null,
    })
  })

  // pins: a streamed chunk is appended only up to the cap, never splitting a character
  it('appends a chunk only up to the cap', () => {
    const first = appendBounded('', 0, 'a'.repeat(MAX_TEXT_BYTES - 2))
    expect(first).toMatchObject({ bytes: MAX_TEXT_BYTES - 2, truncated: false })

    // A four-byte character does not fit in the last two bytes, so nothing is appended.
    expect(appendBounded(first.text, first.bytes, '🙂x')).toEqual({
      text: first.text,
      bytes: first.bytes,
      truncated: true,
    })

    // Exactly four bytes of room: the character fits whole.
    expect(appendBounded('a'.repeat(MAX_TEXT_BYTES - 4), MAX_TEXT_BYTES - 4, '🙂')).toMatchObject({
      bytes: MAX_TEXT_BYTES,
      truncated: false,
    })

    // No room at all is still a cut, with the text unchanged.
    expect(appendBounded('x'.repeat(MAX_TEXT_BYTES), MAX_TEXT_BYTES, 'more')).toEqual({
      text: 'x'.repeat(MAX_TEXT_BYTES),
      bytes: MAX_TEXT_BYTES,
      truncated: true,
    })
  })

  // pins: clearing the history never drops a call that is still running
  it('clears finished calls only, and a running call finishes afterwards', () => {
    const ledger = createModelCallLedger(database)
    ledger.begin('https://example.test', 'ask', 'a', { requestText: 'one' })('complete')
    ledger.begin('https://example.test', 'brief', 'b')('error')
    const finish = ledger.begin('https://example.test', 'ask', 'running', {
      requestText: 'still here',
    })

    expect(clearFinished(database)).toBe(2)
    expect(list(database)).toMatchObject([{ id: 'running', outcome: 'in_progress' }])

    finish('complete', { requestBytes: 1, responseBytes: 1, responseText: 'answer' })
    expect(detail(database, 'running')).toMatchObject({
      requestText: 'still here',
      responseText: 'answer',
    })
  })
})
