import { randomUUID } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'
import {
  INBOX_CARD_ACTION_LABEL_MAX,
  INBOX_CARD_BODY_MAX,
  INBOX_CARD_DEDUPE_MAX,
  INBOX_CARD_DRAFT_MAX,
  INBOX_CARD_KIND_MAX,
  INBOX_CARD_META_MAX_BYTES,
  INBOX_CARD_ORIGIN_MAX,
  INBOX_CARD_TITLE_MAX,
  type InboxCardStatus,
} from '../../shared/inbox-cards'

/** The synchronous connection the card store runs on (raw SQL, one transaction at a time). */
export type InboxCardSqlite = Pick<BetterSqlite3.Database, 'prepare' | 'transaction'>

export const DISMISS_RESTORE_WINDOW_MS = 30 * 24 * 60 * 60_000
export const NEW_SINCE_LOOKED_CAP = 999

/** One stored card row, with meta parsed back to an object. */
export interface InboxCardRecord {
  readonly id: string
  readonly kind: string
  readonly origin: string
  readonly title: string
  readonly body: string
  readonly actionLabel: string
  readonly status: InboxCardStatus
  readonly createdAt: number
  readonly windowHours: number
  readonly notifiedAt: number | null
  readonly dismissedAt: number | null
  readonly acceptedAt: number | null
  readonly draft: string | null
  readonly snoozedUntil: number | null
  readonly dedupeKey: string | null
  readonly meta: Readonly<Record<string, unknown>>
}

/** What a producer hands the store. `id` is only for recorded internal seeds. */
export interface NewInboxCard {
  readonly id?: string | undefined
  readonly kind: string
  readonly origin: string
  readonly title: string
  readonly body: string
  readonly actionLabel: string
  readonly windowHours?: number | undefined
  readonly draft?: string | null | undefined
  readonly dedupeKey?: string | null | undefined
  readonly meta?: Readonly<Record<string, unknown>> | undefined
}

interface CardRow {
  readonly id: string
  readonly kind: string
  readonly origin: string
  readonly title: string
  readonly body: string
  readonly action_label: string
  readonly status: string
  readonly created_at: number
  readonly window_hours: number
  readonly notified_at: number | null
  readonly dismissed_at: number | null
  readonly accepted_at: number | null
  readonly draft: string | null
  readonly snoozed_until: number | null
  readonly dedupe_key: string | null
  readonly meta: string
}

const parseMeta = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export const toCardRecord = (row: CardRow): InboxCardRecord => ({
  id: row.id,
  kind: row.kind,
  origin: row.origin,
  title: row.title,
  body: row.body,
  actionLabel: row.action_label,
  status: (row.status === 'accepted' || row.status === 'dismissed'
    ? row.status
    : 'waiting') as InboxCardStatus,
  createdAt: row.created_at,
  windowHours: row.window_hours,
  notifiedAt: row.notified_at,
  dismissedAt: row.dismissed_at,
  acceptedAt: row.accepted_at,
  draft: row.draft,
  snoozedUntil: row.snoozed_until,
  dedupeKey: row.dedupe_key,
  meta: parseMeta(row.meta),
})

const COLUMNS = `id, kind, origin, title, body, action_label, status, created_at, window_hours,
  notified_at, dismissed_at, accepted_at, draft, snoozed_until, dedupe_key, meta`

export const findCardRow = (sqlite: InboxCardSqlite, id: string): CardRow | undefined =>
  sqlite.prepare(`SELECT ${COLUMNS} FROM inbox_cards WHERE id = ?`).get(id) as CardRow | undefined

export const findCard = (sqlite: InboxCardSqlite, id: string): InboxCardRecord | null => {
  const row = findCardRow(sqlite, id)
  return row === undefined ? null : toCardRecord(row)
}

export const serializeMeta = (meta: Readonly<Record<string, unknown>>): string =>
  JSON.stringify(meta)

/**
 * The plain bounds every producer and edit must pass. Returns the refusal in
 * plain words, or null when the card is storable. Origin is required: a card
 * with no origin is refused, never guessed.
 */
export const cardBoundsProblem = (card: NewInboxCard): string | null => {
  if (card.origin.trim().length === 0) return 'A suggestion needs an origin.'
  if (card.origin.length > INBOX_CARD_ORIGIN_MAX) return 'That origin is too long.'
  if (card.kind.trim().length === 0) return 'A suggestion needs a kind.'
  if (card.kind.length > INBOX_CARD_KIND_MAX) return 'That kind is too long.'
  if (card.title.trim().length === 0) return 'A suggestion needs a title.'
  if (card.title.length > INBOX_CARD_TITLE_MAX) return 'That title is too long.'
  if (card.body.length > INBOX_CARD_BODY_MAX) return 'That suggestion text is too long.'
  if (card.actionLabel.trim().length === 0) return 'A suggestion needs an action label.'
  if (card.actionLabel.length > INBOX_CARD_ACTION_LABEL_MAX) return 'That action label is too long.'
  if (card.draft !== undefined && card.draft !== null && card.draft.length > INBOX_CARD_DRAFT_MAX) {
    return 'That draft is too long.'
  }
  if (
    card.dedupeKey !== undefined &&
    card.dedupeKey !== null &&
    card.dedupeKey.length > INBOX_CARD_DEDUPE_MAX
  ) {
    return 'That dedupe key is too long.'
  }
  if (card.meta !== undefined) {
    let size: number
    try {
      size = new TextEncoder().encode(serializeMeta(card.meta)).length
    } catch {
      return 'That suggestion detail could not be saved.'
    }
    if (size > INBOX_CARD_META_MAX_BYTES) return 'That suggestion detail is too long.'
  }
  return null
}

export const draftBoundsProblem = (draft: string): string | null =>
  draft.length > INBOX_CARD_DRAFT_MAX ? 'That draft is too long.' : null

/** Inserts one waiting card. The caller owns the surrounding transaction. */
export const insertCard = (
  sqlite: InboxCardSqlite,
  card: NewInboxCard,
  nowMs: number,
): InboxCardRecord => {
  const id = card.id ?? randomUUID()
  sqlite
    .prepare(
      `INSERT INTO inbox_cards (id, kind, origin, title, body, action_label, status, created_at,
        window_hours, notified_at, dismissed_at, accepted_at, draft, snoozed_until, dedupe_key, meta)
       VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, NULL, NULL, NULL, ?, NULL, ?, ?)`,
    )
    .run(
      id,
      card.kind,
      card.origin,
      card.title,
      card.body,
      card.actionLabel,
      nowMs,
      card.windowHours ?? 24,
      card.draft ?? null,
      card.dedupeKey ?? null,
      serializeMeta(card.meta ?? {}),
    )
  const stored = findCard(sqlite, id)
  if (stored === null) throw new Error('The suggestion card was not stored.')
  return stored
}

/** The live card already carrying this dedupe key (waiting or accepted), if any. */
export const findByDedupeKey = (
  sqlite: InboxCardSqlite,
  dedupeKey: string,
): InboxCardRecord | null => {
  const row = sqlite
    .prepare(
      `SELECT ${COLUMNS} FROM inbox_cards
       WHERE dedupe_key = ? AND status IN ('waiting', 'accepted')
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .get(dedupeKey) as CardRow | undefined
  return row === undefined ? null : toCardRecord(row)
}

/**
 * Any card carrying this dedupe key, whatever its status. Mail kinds file
 * against this: a dismissed or accepted card must suppress a refile just as
 * a waiting one does, or the next poll mints a twin.
 */
export const findByDedupeKeyAnyStatus = (
  sqlite: InboxCardSqlite,
  dedupeKey: string,
): InboxCardRecord | null => {
  const row = sqlite
    .prepare(
      `SELECT ${COLUMNS} FROM inbox_cards
       WHERE dedupe_key = ?
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .get(dedupeKey) as CardRow | undefined
  return row === undefined ? null : toCardRecord(row)
}

/**
 * Deletes dismissed cards older than the 30 day restore window. Returns how
 * many went. Accepted cards are kept forever by this prune.
 */
export const pruneExpiredDismissed = (sqlite: InboxCardSqlite, nowMs: number): number => {
  const cutoff = nowMs - DISMISS_RESTORE_WINDOW_MS
  return sqlite
    .prepare(`DELETE FROM inbox_cards WHERE status = 'dismissed' AND dismissed_at < ?`)
    .run(cutoff).changes
}

/** Deletes exactly the given ids (the recorded sample seeds); nothing else is touched. */
export const deleteCardsByIds = (sqlite: InboxCardSqlite, ids: readonly string[]): number => {
  if (ids.length === 0) return 0
  const remove = sqlite.prepare('DELETE FROM inbox_cards WHERE id = ?')
  let removed = 0
  for (const id of ids) removed += remove.run(id).changes
  return removed
}

export const listWaitingCards = (sqlite: InboxCardSqlite, nowMs: number): InboxCardRecord[] =>
  (
    sqlite
      .prepare(
        `SELECT ${COLUMNS} FROM inbox_cards
         WHERE status = 'waiting' AND (snoozed_until IS NULL OR snoozed_until <= ?)
         ORDER BY created_at DESC, id DESC`,
      )
      .all(nowMs) as CardRow[]
  ).map(toCardRecord)

export const listDismissedCards = (sqlite: InboxCardSqlite): InboxCardRecord[] =>
  (
    sqlite
      .prepare(
        `SELECT ${COLUMNS} FROM inbox_cards WHERE status = 'dismissed'
         ORDER BY dismissed_at DESC, created_at DESC, id DESC`,
      )
      .all() as CardRow[]
  ).map(toCardRecord)

/** Waiting cards the budget has not reached yet, oldest first, snoozed ones left alone. */
export const listPendingNotificationCards = (
  sqlite: InboxCardSqlite,
  nowMs: number,
): InboxCardRecord[] =>
  (
    sqlite
      .prepare(
        `SELECT ${COLUMNS} FROM inbox_cards
         WHERE status = 'waiting' AND notified_at IS NULL
           AND (snoozed_until IS NULL OR snoozed_until <= ?)
         ORDER BY created_at ASC, id ASC`,
      )
      .all(nowMs) as CardRow[]
  ).map(toCardRecord)
