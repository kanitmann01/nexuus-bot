// @vitest-environment node
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { handleLedgerList } from './ipc'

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
