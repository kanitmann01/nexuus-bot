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

/** Longest request or response text kept for one call; the rest is cut and flagged. */
export const MAX_TEXT_BYTES = 262_144
/**
 * Finished calls kept on disk. The call that just finished and any call still
 * running are kept on top of this; older rows are pruned when the ledger opens
 * and after each call.
 */
export const LEDGER_RETENTION_ROWS = 500

/** Read one page of model-call metadata, newest first, with the same tie-break as retention. */
export const list = (db: Pick<DatabaseHandle, 'sqlite'>, page: LedgerPage = {}): unknown[] => {
  const limit = Math.min(MAX_LEDGER_LIMIT, Math.max(1, page.limit ?? DEFAULT_LEDGER_LIMIT))
  const offset = Math.max(0, page.offset ?? 0)
  return db.sqlite
    .prepare(`SELECT id, endpoint, started_at AS startedAt, purpose, outcome,
      duration_ms AS durationMs, request_bytes AS requestBytes, response_bytes AS responseBytes
      FROM model_calls ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?`)
    .all(limit, offset)
}

/** One call's stored text, fetched on demand so list pages stay bounded. */
export interface LedgerDetail {
  readonly id: string
  readonly requestText: string | null
  readonly responseText: string | null
  readonly requestTruncated: boolean
  readonly responseTruncated: boolean
}

interface DetailRow {
  readonly id: string
  readonly requestText: string | null
  readonly responseText: string | null
  readonly requestTruncated: number
  readonly responseTruncated: number
}

/** Read one call's text by id; undefined when the row no longer exists. */
export const detail = (
  db: Pick<DatabaseHandle, 'sqlite'>,
  id: string,
): LedgerDetail | undefined => {
  const row = db.sqlite
    .prepare(`SELECT id, request_text AS requestText, response_text AS responseText,
      request_truncated AS requestTruncated, response_truncated AS responseTruncated
      FROM model_calls WHERE id = ?`)
    .get(id) as DetailRow | undefined
  return (
    row && {
      id: row.id,
      requestText: row.requestText,
      responseText: row.responseText,
      requestTruncated: row.requestTruncated !== 0,
      responseTruncated: row.responseTruncated !== 0,
    }
  )
}

/** Delete every finished call and report how many rows went; a call in progress stays. */
export const clearFinished = (db: Pick<DatabaseHandle, 'sqlite'>): number =>
  db.sqlite.prepare("DELETE FROM model_calls WHERE outcome <> 'in_progress'").run().changes

interface BoundedText {
  readonly text: string
  readonly truncated: boolean
}

/**
 * Cut text to MAX_TEXT_BYTES on a code point boundary, so a multi-byte
 * character is never split and the stored text stays valid UTF-8.
 */
const cutText = (value: string): BoundedText => {
  const { text, truncated } = appendBounded('', 0, value)
  return { text, truncated }
}

/**
 * Append one streamed chunk under the same cap. `bytes` is the UTF-8 size of
 * `current`, tracked by the caller so a long stream is never re-measured.
 */
export const appendBounded = (
  current: string,
  bytes: number,
  chunk: string,
): BoundedText & { readonly bytes: number } => {
  const room = MAX_TEXT_BYTES - bytes
  const chunkBytes = Buffer.byteLength(chunk, 'utf8')
  if (chunkBytes <= room)
    return { text: current + chunk, bytes: bytes + chunkBytes, truncated: false }
  let text = current
  let kept = bytes
  for (const point of chunk) {
    const size = Buffer.byteLength(point, 'utf8')
    if (kept + size > MAX_TEXT_BYTES) return { text, bytes: kept, truncated: true }
    text += point
    kept += size
  }
  return { text, bytes: kept, truncated: false }
}

export interface ModelCallBytes {
  /** UTF-8 bytes in the JSON request body, excluding headers. */
  requestBytes: number | null
  /** UTF-8 bytes of answer text received, excluding provider framing. */
  responseBytes: number | null
  /** Answer text to keep; cut to the cap here, and never stored for a failed call. */
  responseText?: string | undefined
  /** Set when the caller already cut the text; the stored flag keeps the cut. */
  responseTruncated?: boolean | undefined
}

/** The request body to keep with the row written before egress. */
export interface ModelCallRequestText {
  requestText?: string | undefined
  /** Set when the caller already cut the text; the stored flag keeps the cut. */
  requestTruncated?: boolean | undefined
}

export type ModelCallPurpose = 'ask' | 'model_chat' | 'memory' | 'brief' | 'calendar'

export interface ModelCallLedger {
  begin(
    endpoint: string,
    purpose: ModelCallPurpose,
    callId?: string,
    request?: ModelCallRequestText,
  ): (outcome: 'complete' | 'error' | 'cancelled', bytes?: ModelCallBytes) => void
}

/**
 * Keep the newest LEDGER_RETENTION_ROWS finished calls, and always `keepId`
 * (the call that just finished, which may have started before all of them).
 * A call still in progress is never pruned and does not count against the
 * kept rows. A started_at tie breaks by insertion order, newest first.
 */
const prune = (sqlite: DatabaseHandle['sqlite'], keepId = ''): void => {
  sqlite
    .prepare(
      `DELETE FROM model_calls WHERE outcome <> 'in_progress' AND id <> ? AND id NOT IN (
        SELECT id FROM model_calls WHERE outcome <> 'in_progress'
        ORDER BY started_at DESC, rowid DESC LIMIT ?
      )`,
    )
    .run(keepId, LEDGER_RETENTION_ROWS)
}

/**
 * Records one row per model call. The key, header values and URL credentials
 * are never recorded; the request and response text are kept locally, bounded
 * by the cap above. The row is inserted before egress, so a failed insert
 * blocks the call.
 */
export const createModelCallLedger = (db: DatabaseHandle): ModelCallLedger => {
  // A call left in progress by a previous run has no honest duration: the
  // time since it started includes the app being closed, so it stays NULL.
  db.sqlite
    .prepare(
      "UPDATE model_calls SET outcome = 'interrupted', duration_ms = NULL WHERE outcome = 'in_progress'",
    )
    .run()
  prune(db.sqlite)
  return {
    begin(endpoint, purpose, callId, request) {
      const origin = new URL(endpoint).origin
      const started = Date.now()
      const id = callId ?? randomUUID()
      const sent = request?.requestText === undefined ? undefined : cutText(request.requestText)
      // The text rides the same INSERT that precedes egress: if this fails, nothing is sent.
      db.sqlite
        .prepare(
          `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome, request_text, request_truncated)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          id,
          origin,
          started,
          purpose,
          'in_progress',
          sent?.text ?? null,
          (sent?.truncated ?? false) || (request?.requestTruncated ?? false) ? 1 : 0,
        )
      let finished = false
      return (outcome, bytes) => {
        if (finished) return
        // A failed call keeps no answer text; the outcome and byte count say enough.
        const answer =
          outcome === 'error' || bytes?.responseText === undefined
            ? undefined
            : cutText(bytes.responseText)
        // A flag describes stored text, so it is 0 when none is stored.
        const answerTruncated =
          answer !== undefined && (answer.truncated || (bytes?.responseTruncated ?? false))
        db.sqlite
          .prepare(
            `UPDATE model_calls SET duration_ms = ?, outcome = ?, request_bytes = ?, response_bytes = ?,
             response_text = ?, response_truncated = ? WHERE id = ?`,
          )
          .run(
            Math.max(0, Date.now() - started),
            outcome,
            bytes?.requestBytes ?? null,
            bytes?.responseBytes ?? null,
            answer?.text ?? null,
            answerTruncated ? 1 : 0,
            id,
          )
        finished = true
        // The call that just finished is kept even when it started long ago.
        prune(db.sqlite, id)
      }
    },
  }
}
