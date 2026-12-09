import { randomUUID } from 'node:crypto'
import type { DatabaseHandle } from '../database/database'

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
  const now = Date.now()
  db.sqlite
    .prepare(
      "UPDATE model_calls SET outcome = 'interrupted', duration_ms = max(0, ? - started_at) WHERE outcome = 'in_progress'",
    )
    .run(now)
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
