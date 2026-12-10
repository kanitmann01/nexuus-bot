import { desc, eq } from 'drizzle-orm'
import type { InboxItem } from '../../shared/ipc-contract'
import type { DatabaseHandle } from './database'
import { type InboxItemRow, inboxItems, type NewInboxItemRow } from './schema'
import { getSetting, INBOX_SEEDED_SETTING_KEY, setSetting } from './settings-repository'

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type InboxDatabase = Pick<DatabaseHandle, 'orm'>

/** The synchronous connection the conditional update runs on. */
export type InboxSqlite = Pick<DatabaseHandle, 'sqlite'>

const toInboxItem = (row: InboxItemRow): InboxItem => ({
  id: row.id,
  title: row.title,
  body: row.body,
  source: row.source,
  receivedAt: row.receivedAt.getTime(),
  read: row.read,
})

/** Every inbox item, newest first, as the plain shape the bridge carries. */
export const listInboxItems = (database: InboxDatabase): InboxItem[] =>
  database.orm
    .select()
    .from(inboxItems)
    .orderBy(desc(inboxItems.receivedAt), desc(inboxItems.id))
    .all()
    .map(toInboxItem)

/**
 * Marks one unread item read in a single conditional statement. Returns the
 * number of changed rows: 1 means this call executed the change, 0 means the
 * item was missing or already read. A failing statement throws and leaves the
 * row untouched, so a caller never sees a partial effect.
 */
export const markInboxItemRead = (database: InboxSqlite, itemId: string): number =>
  database.sqlite.prepare('UPDATE inbox_items SET read = 1 WHERE id = ? AND read = 0').run(itemId)
    .changes

export interface ActionReceipt {
  readonly proposalId: string
  readonly itemId: string
  readonly executedAt: Date
}

/** `executed` only after the receipt and the read flag committed together. */
export type ActionExecution = 'executed' | 'unavailable'

class RefusedExecution extends Error {}
const refusedExecution = new RefusedExecution('action execution refused')

/**
 * Executes one approved proposal in one synchronous SQLite transaction: insert
 * its unique receipt, then mark the stored item read only if it is still
 * unread. A duplicate receipt or a missing/already-read target rolls the whole
 * transaction back and reports `unavailable`; an unexpected database error is
 * rethrown so the caller can report `INTERNAL`. There is no async gap inside.
 */
export const executeMarkRead = (database: InboxSqlite, receipt: ActionReceipt): ActionExecution => {
  const { sqlite } = database
  const findReceipt = sqlite.prepare('SELECT 1 FROM action_receipts WHERE proposal_id = ?')
  const insertReceipt = sqlite.prepare(
    'INSERT INTO action_receipts (proposal_id, item_id, executed_at) VALUES (?, ?, ?)',
  )

  try {
    return sqlite.transaction((): ActionExecution => {
      if (findReceipt.get(receipt.proposalId) !== undefined) return 'unavailable'
      insertReceipt.run(receipt.proposalId, receipt.itemId, receipt.executedAt.getTime())
      if (markInboxItemRead(database, receipt.itemId) !== 1) throw refusedExecution
      return 'executed'
    })()
  } catch (error) {
    if (error === refusedExecution) return 'unavailable'
    throw error
  }
}

/** One inbox line as the mail watch would store it. */
export interface MailThreadItem {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly source: string
  readonly receivedAt: number
}

/** What an upsert did, so a poll can report honest counts. */
export type MailItemUpsert = 'created' | 'updated' | 'unchanged'

/**
 * Files one mail thread as an inbox line without ever reopening a read item.
 *
 * The id is stable per thread, so a newer message refreshes the line instead
 * of stacking a second one. The read flag belongs to the user: an update keeps
 * it, and an older message never overwrites a newer line.
 */
export const upsertMailThreadItem = (
  database: InboxSqlite,
  item: MailThreadItem,
): MailItemUpsert => {
  const { sqlite } = database
  const existing = sqlite
    .prepare('SELECT received_at FROM inbox_items WHERE id = ?')
    .get(item.id) as { received_at: number } | undefined
  if (existing === undefined) {
    sqlite
      .prepare(
        'INSERT INTO inbox_items (id, title, body, source, received_at, read) VALUES (?, ?, ?, ?, ?, 0)',
      )
      .run(item.id, item.title, item.body, item.source, item.receivedAt)
    return 'created'
  }
  if (item.receivedAt <= existing.received_at) return 'unchanged'
  sqlite
    .prepare('UPDATE inbox_items SET title = ?, body = ?, source = ?, received_at = ? WHERE id = ?')
    .run(item.title, item.body, item.source, item.receivedAt, item.id)
  return 'updated'
}

/** One stored inbox line by id, or null when it is gone. */
export const findInboxItem = (database: InboxDatabase, itemId: string): InboxItem | null => {
  const row = database.orm.select().from(inboxItems).where(eq(inboxItems.id, itemId)).get()
  return row === undefined ? null : toInboxItem(row)
}

/** Removes one inbox line; returns whether a row was there. */
export const deleteInboxItem = (database: InboxSqlite, itemId: string): boolean =>
  database.sqlite.prepare('DELETE FROM inbox_items WHERE id = ?').run(itemId).changes === 1

/**
 * Drops mail lines whose thread is no longer in the watched folder.
 *
 * The folder is the source of truth, so a deleted or renamed .eml cannot leave
 * a row behind forever. Only ids this watch owns are considered; other inbox
 * lines are never touched.
 */
export const pruneMailThreadItems = (
  database: InboxSqlite,
  keepIds: ReadonlySet<string>,
  prefix: string,
): number => {
  const rows = database.sqlite
    .prepare('SELECT id FROM inbox_items WHERE id LIKE ?')
    .all(`${prefix}%`) as { id: string }[]
  const remove = database.sqlite.prepare('DELETE FROM inbox_items WHERE id = ?')
  let removed = 0
  for (const row of rows) {
    if (!keepIds.has(row.id)) removed += remove.run(row.id).changes
  }
  return removed
}

const starterItems = (now: Date): NewInboxItemRow[] => [
  {
    id: 'welcome',
    title: 'Welcome to Nexuus',
    body: 'Your desk is local. Everything you see here stays on this machine.',
    source: 'Nexuus',
    receivedAt: now,
    read: false,
  },
  {
    id: 'inbox-first-run',
    title: 'This is your inbox',
    body: 'Messages and requests from your agent land here.',
    source: 'Nexuus',
    receivedAt: new Date(now.getTime() - 1000),
    read: false,
  },
]

/**
 * Writes the starter items once, on the first run of a store, so a later
 * empty Inbox stays empty instead of re-seeding itself. Returns how many
 * rows were inserted.
 */
export const seedInboxIfEmpty = (database: InboxDatabase, now: Date = new Date()): number => {
  if (getSetting(database, INBOX_SEEDED_SETTING_KEY) === '1') return 0
  const existing = database.orm.select({ id: inboxItems.id }).from(inboxItems).limit(1).all()
  if (existing.length > 0) {
    setSetting(database, INBOX_SEEDED_SETTING_KEY, '1')
    return 0
  }

  const items = starterItems(now)
  database.orm.insert(inboxItems).values(items).run()
  setSetting(database, INBOX_SEEDED_SETTING_KEY, '1')
  return items.length
}
