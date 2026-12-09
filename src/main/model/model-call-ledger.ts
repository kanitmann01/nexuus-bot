import { randomUUID } from 'node:crypto'
import type { DatabaseHandle } from '../database/database'

/** A bounded page of model-call metadata rows, newest first. */
export interface LedgerPage {
  /** Rows to skip, newest first. */
  readonly offset?: number | undefined
  /** Rows to return; 50 when omitted, never more than 200. */
  readonly limit?: number | undefined
}

const DEFAULT_LEDGER_LIMIT = 50
const MAX_LEDGER_LIMIT = 200

/** Read one page of model-call metadata, newest first. */
export const list = (db: Pick<DatabaseHandle, 'sqlite'>, page: LedgerPage = {}): unknown[] => {
  const limit = Math.min(MAX_LEDGER_LIMIT, Math.max(1, page.limit ?? DEFAULT_LEDGER_LIMIT))
  const offset = Math.max(0, page.offset ?? 0)
  return db.sqlite
    .prepare(`SELECT id, endpoint, started_at AS startedAt, purpose, outcome,
      duration_ms AS durationMs, request_bytes AS requestBytes, response_bytes AS responseBytes
      FROM model_calls ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(limit, offset)
}

export interface ModelCallBytes {
  /** UTF-8 bytes in the JSON request body, excluding headers. */
  requestBytes: number | null
  /** UTF-8 bytes of answer text received, excluding provider framing. */
  responseBytes: number | null
}

export type ModelCallPurpose = 'ask' | 'model_chat' | 'memory' | 'brief'

export interface ModelCallLedger {
  begin(
    endpoint: string,
    purpose: ModelCallPurpose,
    callId?: string,
  ): (outcome: 'complete' | 'error' | 'cancelled', bytes?: ModelCallBytes) => void
}

/** Metadata only: never record prompts, responses, credentials or URL parameters. */
export const createModelCallLedger = (db: DatabaseHandle): ModelCallLedger => {
  // A call left in progress by a previous run has no honest duration: the
  // time since it started includes the app being closed, so it stays NULL.
  db.sqlite
    .prepare(
      "UPDATE model_calls SET outcome = 'interrupted', duration_ms = NULL WHERE outcome = 'in_progress'",
    )
    .run()
  return {
    begin(endpoint, purpose, callId) {
      const origin = new URL(endpoint).origin
      const started = Date.now()
      const id = callId ?? randomUUID()
      db.sqlite
        .prepare(
          'INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome) VALUES (?, ?, ?, ?, NULL, ?)',
        )
        .run(id, origin, started, purpose, 'in_progress')
      let finished = false
      return (outcome, bytes) => {
        if (finished) return
        db.sqlite
          .prepare(
            'UPDATE model_calls SET duration_ms = ?, outcome = ?, request_bytes = ?, response_bytes = ? WHERE id = ?',
          )
          .run(
            Math.max(0, Date.now() - started),
            outcome,
            bytes?.requestBytes ?? null,
            bytes?.responseBytes ?? null,
            id,
          )
        finished = true
      }
    },
  }
}
