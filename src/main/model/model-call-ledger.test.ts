// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger, list } from './model-call-ledger'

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
})
