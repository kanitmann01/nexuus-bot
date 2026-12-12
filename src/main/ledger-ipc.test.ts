// @vitest-environment node
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { handleLedgerClear, handleLedgerDetail, handleLedgerList } from './ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }

describe('handleLedgerList', () => {
  it('rejects an untrusted sender before validating or reading', () => {
    expect(
      handleLedgerList({ senderUrl: 'https://evil.example', payload: {}, navigationTargets }),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
  })

  it('rejects a malformed payload before reading', () => {
    expect(
      handleLedgerList({
        senderUrl: appFileUrl,
        payload: { offset: -1 },
        navigationTargets,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    })
  })

  it('returns at most 50 newest rows with only the eight stored fields', () => {
    const sqlite = new Database(':memory:')
    try {
      sqlite.exec(`CREATE TABLE model_calls (id TEXT, endpoint TEXT, started_at INTEGER, purpose TEXT,
        outcome TEXT, duration_ms INTEGER, request_bytes INTEGER, response_bytes INTEGER, extra TEXT)`)
      const insert = sqlite.prepare('INSERT INTO model_calls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      for (let i = 0; i < 51; i++)
        insert.run(
          `call-${i}`,
          'https://example.test',
          i,
          'ask',
          'complete',
          i,
          i + 1,
          i + 2,
          'secret',
        )
      const result = handleLedgerList({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        database: { sqlite },
      })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('ledger request failed')
      expect(result.data).toHaveLength(50)
      expect(result.data.map((row) => row.startedAt)).toEqual(
        Array.from({ length: 50 }, (_, i) => 50 - i),
      )
      expect(result.data[0]).toEqual({
        id: 'call-50',
        endpoint: 'https://example.test',
        startedAt: 50,
        purpose: 'ask',
        outcome: 'complete',
        durationMs: 50,
        requestBytes: 51,
        responseBytes: 52,
      })
      for (const row of result.data)
        expect(Object.keys(row).sort()).toEqual([
          'durationMs',
          'endpoint',
          'id',
          'outcome',
          'purpose',
          'requestBytes',
          'responseBytes',
          'startedAt',
        ])
    } finally {
      sqlite.close()
    }
  })

  it('reaches every row by paging newest first', () => {
    const sqlite = new Database(':memory:')
    try {
      sqlite.exec(`CREATE TABLE model_calls (id TEXT, endpoint TEXT, started_at INTEGER, purpose TEXT,
        outcome TEXT, duration_ms INTEGER, request_bytes INTEGER, response_bytes INTEGER)`)
      const insert = sqlite.prepare('INSERT INTO model_calls VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      for (let i = 0; i < 5; i++)
        insert.run(`call-${i}`, 'https://example.test', i, 'ask', 'complete', i, i, i)
      const page = handleLedgerList({
        senderUrl: appFileUrl,
        payload: { offset: 2, limit: 2 },
        navigationTargets,
        database: { sqlite },
      })
      expect(page.ok).toBe(true)
      if (!page.ok) throw new Error('ledger request failed')
      expect(page.data.map((row) => row.startedAt)).toEqual([2, 1])
    } finally {
      sqlite.close()
    }
  })
})

/** The migrated table shape, so detail and clear read the real columns. */
const ledgerTable = (sqlite: Database.Database): void => {
  sqlite.exec(`CREATE TABLE model_calls (id TEXT PRIMARY KEY, endpoint TEXT, started_at INTEGER,
    purpose TEXT, outcome TEXT, duration_ms INTEGER, request_bytes INTEGER, response_bytes INTEGER,
    request_text TEXT, response_text TEXT,
    request_truncated INTEGER NOT NULL DEFAULT 0, response_truncated INTEGER NOT NULL DEFAULT 0)`)
  sqlite
    .prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome, request_text, response_text,
        request_truncated, response_truncated) VALUES (?, 'https://example.test', 1, 'ask', 'complete', ?, ?, ?, ?)`,
    )
    .run('known', 'what I sent', 'what came back', 0, 1)
}

describe('handleLedgerDetail', () => {
  // pins: a foreign frame never reads stored text
  it('rejects an untrusted sender before validating or reading', () => {
    expect(
      handleLedgerDetail({
        senderUrl: 'https://evil.example',
        payload: { id: 'x' },
        navigationTargets,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
  })

  // pins: the id is validated and bounded before it reaches SQL
  it('rejects a payload without a bounded id', () => {
    for (const payload of [
      undefined,
      {},
      { id: '' },
      { id: 'x'.repeat(201) },
      { id: 7 },
      { id: 'x', extra: true },
    ]) {
      expect(handleLedgerDetail({ senderUrl: appFileUrl, payload, navigationTargets })).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      })
    }
  })

  // pins: the detail carries the stored text and both flags for the open row
  it('answers a known id with its stored text and flags', () => {
    const sqlite = new Database(':memory:')
    try {
      ledgerTable(sqlite)
      expect(
        handleLedgerDetail({
          senderUrl: appFileUrl,
          payload: { id: 'known' },
          navigationTargets,
          database: { sqlite },
        }),
      ).toEqual({
        ok: true,
        data: {
          id: 'known',
          requestText: 'what I sent',
          responseText: 'what came back',
          requestTruncated: false,
          responseTruncated: true,
        },
      })
    } finally {
      sqlite.close()
    }
  })

  // pins: a cleared or stale id is reported as gone, not as an empty call
  it('says an unknown id is no longer recorded', () => {
    const sqlite = new Database(':memory:')
    try {
      ledgerTable(sqlite)
      expect(
        handleLedgerDetail({
          senderUrl: appFileUrl,
          payload: { id: 'never' },
          navigationTargets,
          database: { sqlite },
        }),
      ).toEqual({
        ok: false,
        error: { code: 'LEDGER_NOT_FOUND', message: expect.any(String) },
      })
    } finally {
      sqlite.close()
    }
  })

  it('reports the ledger unavailable when there is no database', () => {
    expect(
      handleLedgerDetail({ senderUrl: appFileUrl, payload: { id: 'x' }, navigationTargets }),
    ).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: expect.any(String) },
    })
  })
})

describe('handleLedgerClear', () => {
  // pins: clearing stored text needs the app's own renderer
  it('rejects an untrusted sender', () => {
    expect(
      handleLedgerClear({
        senderUrl: 'https://evil.example',
        payload: undefined,
        navigationTargets,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
  })

  // pins: the channel takes no arguments
  it('rejects arguments it does not take', () => {
    expect(
      handleLedgerClear({
        senderUrl: appFileUrl,
        payload: { id: 'x' },
        navigationTargets,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    })
  })

  // pins: one call clears finished calls, reports the count, keeps a running one, and a second finds none
  it('clears finished calls and reports the count', () => {
    const sqlite = new Database(':memory:')
    try {
      ledgerTable(sqlite)
      sqlite
        .prepare(
          `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome)
           VALUES ('running', 'https://example.test', 2, 'ask', 'in_progress')`,
        )
        .run()
      const clear = () =>
        handleLedgerClear({
          senderUrl: appFileUrl,
          payload: undefined,
          navigationTargets,
          database: { sqlite },
        })
      expect(clear()).toEqual({ ok: true, data: { cleared: 1 } })
      expect(clear()).toEqual({ ok: true, data: { cleared: 0 } })
      expect(sqlite.prepare("SELECT outcome FROM model_calls WHERE id = 'running'").get()).toEqual({
        outcome: 'in_progress',
      })
    } finally {
      sqlite.close()
    }
  })
})
