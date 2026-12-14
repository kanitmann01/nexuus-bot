import { z } from 'zod'
import {
  type Commitment,
  type CommitmentErrorCode,
  commitmentSchema,
  MAX_COMMITMENT_TEXT,
} from '../../shared/commitment'
import type { DatabaseHandle } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'

/**
 * The commitments store: what Kanit said he would do, kept until he finishes it
 * or sets it aside. Rows are never deleted, so a completed or dismissed
 * commitment keeps its history.
 *
 * It rides the app's `meta` table as one JSON document rather than taking a
 * table of its own: a new table is a database migration and the migration
 * numbering is the Chief of Staff's call, not this store's. Moving it to
 * SQLite rows later is that decision, and this interface does not change.
 */

/** The `meta` key holding the whole commitments document. */
export const COMMITMENTS_SETTING_KEY = 'commitments'

/** Rows kept in total, and open ones at once. */
export const MAX_COMMITMENTS = 200
export const MAX_ACTIVE_COMMITMENTS = 100

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type CommitmentsDatabase = Pick<DatabaseHandle, 'orm'>

export type CommitmentsResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false
      readonly error: { readonly code: CommitmentErrorCode; readonly message: string }
    }

const documentSchema = z.strictObject({
  version: z.literal(1),
  commitments: z.array(commitmentSchema).max(MAX_COMMITMENTS),
})
type CommitmentsDocument = z.infer<typeof documentSchema>

const emptyDocument = (): CommitmentsDocument => ({ version: 1, commitments: [] })

const refuse = <T>(code: CommitmentErrorCode, message: string): CommitmentsResult<T> => ({
  ok: false,
  error: { code, message },
})

const unavailable = <T>(): CommitmentsResult<T> =>
  refuse('COMMITMENTS_UNAVAILABLE', 'The commitments could not be read. Nothing was changed.')

/**
 * Parse the stored document. A missing document is an empty list; a document
 * that cannot be trusted is reported and never replaced, so a bad write cannot
 * destroy commitments that a later version could still read.
 */
const read = (database: CommitmentsDatabase): CommitmentsResult<CommitmentsDocument> => {
  let raw: string | null
  try {
    raw = getSetting(database, COMMITMENTS_SETTING_KEY)
  } catch {
    // A closed or broken database is a read failure, never an empty list.
    return unavailable()
  }
  if (raw === null) return { ok: true, data: emptyDocument() }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return unavailable()
  }
  const document = documentSchema.safeParse(parsed)
  return document.success ? { ok: true, data: document.data } : unavailable()
}

const write = (
  database: CommitmentsDatabase,
  document: CommitmentsDocument,
  now: number,
): boolean => {
  try {
    setSetting(database, COMMITMENTS_SETTING_KEY, JSON.stringify(document), new Date(now))
    return true
  } catch {
    return false
  }
}

const notSaved = <T>(): CommitmentsResult<T> =>
  refuse('COMMITMENTS_UNAVAILABLE', 'The commitments could not be saved. Nothing was changed.')

/** One line, trimmed, with runs of whitespace folded to a single space. */
export const normalizeCommitmentText = (text: string): string => text.replace(/\s+/gu, ' ').trim()

/** Every commitment, oldest first, terminal rows included. */
export const listCommitments = (database: CommitmentsDatabase): CommitmentsResult<Commitment[]> => {
  const document = read(database)
  return document.ok ? { ok: true, data: [...document.data.commitments] } : document
}

/** Add one open commitment. `id` and `now` are injected so tests are exact. */
export const addCommitment = (
  database: CommitmentsDatabase,
  input: { readonly text: string; readonly id: string; readonly now: number },
): CommitmentsResult<Commitment> => {
  const text = normalizeCommitmentText(input.text)
  if (text.length === 0) return refuse('COMMITMENT_EMPTY', 'A commitment needs some text.')
  if ([...text].length > MAX_COMMITMENT_TEXT) {
    return refuse(
      'COMMITMENT_TOO_LONG',
      `A commitment is at most ${MAX_COMMITMENT_TEXT} characters.`,
    )
  }
  const document = read(database)
  if (!document.ok) return document
  const stored = document.data.commitments
  // Terminal rows are history, and the feedback ledger already keeps the
  // decisions; when the list is full the oldest of them make room rather than
  // locking the store forever.
  let rows = stored
  if (stored.length >= MAX_COMMITMENTS) {
    const room = stored.length - MAX_COMMITMENTS + 1
    const terminal = stored.filter((row) => row.status !== 'active')
    if (terminal.length < room) {
      return refuse(
        'COMMITMENT_LIMIT',
        'The commitments list is full; finish or dismiss some first.',
      )
    }
    const dropped = new Set(terminal.slice(0, room).map((row) => row.id))
    rows = stored.filter((row) => !dropped.has(row.id))
  }
  if (rows.filter((row) => row.status === 'active').length >= MAX_ACTIVE_COMMITMENTS) {
    return refuse('COMMITMENT_LIMIT', 'Too many open commitments; finish or dismiss some first.')
  }
  const row: Commitment = {
    id: input.id,
    text,
    status: 'active',
    createdAt: input.now,
    updatedAt: input.now,
  }
  if (!write(database, { version: 1, commitments: [...rows, row] }, input.now)) return notSaved()
  return { ok: true, data: row }
}

/** Edit the text of one open commitment. A finished or set-aside row keeps its text. */
export const editCommitmentText = (
  database: CommitmentsDatabase,
  input: { readonly id: string; readonly text: string; readonly now: number },
): CommitmentsResult<Commitment> => {
  const text = normalizeCommitmentText(input.text)
  if (text.length === 0) return refuse('COMMITMENT_EMPTY', 'A commitment needs some text.')
  if ([...text].length > MAX_COMMITMENT_TEXT) {
    return refuse(
      'COMMITMENT_TOO_LONG',
      `A commitment is at most ${MAX_COMMITMENT_TEXT} characters.`,
    )
  }
  const document = read(database)
  if (!document.ok) return document
  const rows = document.data.commitments
  const index = rows.findIndex((row) => row.id === input.id)
  const current = rows[index]
  if (current === undefined)
    return refuse('COMMITMENT_NOT_FOUND', 'That commitment does not exist.')
  if (current.status !== 'active') {
    return refuse('COMMITMENT_NOT_ACTIVE', 'That commitment is already finished or dismissed.')
  }
  const row: Commitment = { ...current, text, updatedAt: input.now }
  const next = rows.map((existing, position) => (position === index ? row : existing))
  if (!write(database, { version: 1, commitments: next }, input.now)) return notSaved()
  return { ok: true, data: row }
}

/**
 * Reopen a finished or set-aside commitment as the owner action inverse of
 * `setCommitmentStatus`. An already-open row refuses instead of moving, so a
 * repeated click is idempotent. The open cap still applies.
 */
export const reopenCommitment = (
  database: CommitmentsDatabase,
  input: { readonly id: string; readonly now: number },
): CommitmentsResult<Commitment> => {
  const document = read(database)
  if (!document.ok) return document
  const rows = document.data.commitments
  const index = rows.findIndex((row) => row.id === input.id)
  const current = rows[index]
  if (current === undefined)
    return refuse('COMMITMENT_NOT_FOUND', 'That commitment does not exist.')
  if (current.status === 'active') {
    return refuse('COMMITMENT_NOT_ACTIVE', 'That commitment is already open.')
  }
  if (rows.filter((row) => row.status === 'active').length >= MAX_ACTIVE_COMMITMENTS) {
    return refuse('COMMITMENT_LIMIT', 'Too many open commitments; finish or dismiss some first.')
  }
  const row: Commitment = { ...current, status: 'active', updatedAt: input.now }
  const next = rows.map((existing, position) => (position === index ? row : existing))
  if (!write(database, { version: 1, commitments: next }, input.now)) return notSaved()
  return { ok: true, data: row }
}

/** Finish or set aside one open commitment. A terminal row does not move again. */
export const setCommitmentStatus = (
  database: CommitmentsDatabase,
  input: { readonly id: string; readonly status: 'done' | 'dismissed'; readonly now: number },
): CommitmentsResult<Commitment> => {
  const document = read(database)
  if (!document.ok) return document
  const rows = document.data.commitments
  const index = rows.findIndex((row) => row.id === input.id)
  const current = rows[index]
  if (current === undefined)
    return refuse('COMMITMENT_NOT_FOUND', 'That commitment does not exist.')
  if (current.status !== 'active') {
    return refuse('COMMITMENT_NOT_ACTIVE', 'That commitment is already finished or dismissed.')
  }
  const row: Commitment = { ...current, status: input.status, updatedAt: input.now }
  const next = rows.map((existing, position) => (position === index ? row : existing))
  if (!write(database, { version: 1, commitments: next }, input.now)) return notSaved()
  return { ok: true, data: row }
}
