import { randomUUID } from 'node:crypto'
import type { DatabaseHandle } from '../database/database'

export interface ModelCallLedger {
  begin(
    endpoint: string,
    purpose: 'ask' | 'model_chat',
  ): (outcome: 'complete' | 'error' | 'cancelled') => void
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
    begin(endpoint, purpose) {
      const url = new URL(endpoint)
      url.username = ''
      url.password = ''
      url.search = ''
      url.hash = ''
      const started = Date.now()
      const id = randomUUID()
      db.sqlite
        .prepare(
          'INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome) VALUES (?, ?, ?, ?, NULL, ?)',
        )
        .run(id, url.toString(), started, purpose, 'in_progress')
      let finished = false
      return (outcome) => {
        if (finished) return
        db.sqlite
          .prepare('UPDATE model_calls SET duration_ms = ?, outcome = ? WHERE id = ?')
          .run(Math.max(0, Date.now() - started), outcome, id)
        finished = true
      }
    },
  }
}
