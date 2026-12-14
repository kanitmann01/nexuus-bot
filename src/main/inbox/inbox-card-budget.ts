import { randomUUID } from 'node:crypto'
import type { InboxCardSqlite } from './inbox-card-store'

/** The meta key holding when the user last looked at the inbox cards. */
export const INBOX_CARDS_LAST_SEEN_KEY = 'inbox_cards_last_seen_at'

const QUIET_START_HOUR = 18
const QUIET_END_HOUR = 8
const DEFAULT_DAILY_CAP = 3

/** The local calendar day key the ledger counts against. */
export const localDayKey = (date: Date): string => {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Quiet hours are 18:00 up to 08:00 local: 17:59 still notifies, 18:00 waits. */
export const isQuietHour = (date: Date): boolean => {
  const hour = date.getHours()
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR
}

const readMeta = (sqlite: InboxCardSqlite, key: string): string | null => {
  const row = sqlite.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    | { readonly value: string }
    | undefined
  return row?.value ?? null
}

const writeMeta = (sqlite: InboxCardSqlite, key: string, value: string, nowMs: number): void => {
  sqlite
    .prepare(
      `INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, nowMs)
}

/** The budget settings as stored: quiet_hours defaults on, daily_cap defaults to 3. */
export const readBudgetSettings = (
  sqlite: InboxCardSqlite,
): { readonly quietHours: boolean; readonly dailyCap: number } => {
  const quietRaw = readMeta(sqlite, 'quiet_hours')
  const quietHours = quietRaw === null ? true : quietRaw !== '0'
  const capRaw = readMeta(sqlite, 'daily_cap')
  const parsed = capRaw === null ? Number.NaN : Number.parseInt(capRaw, 10)
  const dailyCap = parsed === 0 || parsed === 1 || parsed === 3 ? parsed : DEFAULT_DAILY_CAP
  return { quietHours, dailyCap }
}

export const countNotificationsOnDay = (sqlite: InboxCardSqlite, day: string): number => {
  const row = sqlite
    .prepare('SELECT count(*) AS count FROM inbox_notifications WHERE day = ?')
    .get(day) as { readonly count: number }
  return row.count
}

export type BudgetDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'quiet' | 'cap' | 'inbox-only' }

/**
 * Whether one notice may be spent right now. Cap 0 means inbox only: cards
 * still arrive and stay visible, none is ever marked New.
 */
export const budgetDecision = (sqlite: InboxCardSqlite, now: Date): BudgetDecision => {
  const { quietHours, dailyCap } = readBudgetSettings(sqlite)
  if (dailyCap === 0) return { allowed: false, reason: 'inbox-only' }
  if (quietHours && isQuietHour(now)) return { allowed: false, reason: 'quiet' }
  if (countNotificationsOnDay(sqlite, localDayKey(now)) >= dailyCap) {
    return { allowed: false, reason: 'cap' }
  }
  return { allowed: true }
}

/**
 * Spends ONE ledger row for the given cards (a batch is one digest notice)
 * and stamps them notified inside the caller's transaction, so the decide and
 * the spend commit together or not at all. Returns the stamped ids, or an
 * empty list when the budget says wait (the cards stay visible, unmarked).
 */
export const spendNotification = (
  sqlite: InboxCardSqlite,
  cardIds: readonly string[],
  now: Date,
): readonly string[] => {
  if (cardIds.length === 0) return []
  if (!budgetDecision(sqlite, now).allowed) return []
  const stamp = sqlite.prepare('UPDATE inbox_cards SET notified_at = ? WHERE id = ?')
  const stamped: string[] = []
  for (const id of cardIds) {
    if (stamp.run(now.getTime(), id).changes === 1) stamped.push(id)
  }
  if (stamped.length === 0) return []
  sqlite
    .prepare(
      `INSERT INTO inbox_notifications (id, day, notified_at, card_count, digest)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), localDayKey(now), now.getTime(), stamped.length, stamped.length > 1 ? 1 : 0)
  return stamped
}

/** When the user last looked at the cards, epoch ms (0 when never). */
export const readLastLookedAt = (sqlite: InboxCardSqlite): number => {
  const raw = readMeta(sqlite, INBOX_CARDS_LAST_SEEN_KEY)
  const parsed = raw === null ? 0 : Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export const markLookedAt = (sqlite: InboxCardSqlite, nowMs: number): void => {
  writeMeta(sqlite, INBOX_CARDS_LAST_SEEN_KEY, String(nowMs), nowMs)
}

/**
 * Tomorrow 08:00 local, the morning snooze target. Built from local calendar
 * fields so a DST shift still lands at 08:00 on the desk's clock.
 */
export const tomorrowMorning = (now: Date): Date => {
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0, 0)
  return target
}
