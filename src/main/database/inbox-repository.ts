import { desc } from 'drizzle-orm'
import type { InboxItem } from '../../shared/ipc-contract'
import type { DatabaseHandle } from './database'
import { type InboxItemRow, inboxItems, type NewInboxItemRow } from './schema'

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type InboxDatabase = Pick<DatabaseHandle, 'orm'>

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
 * Writes the starter items only when the store is empty, so a first run has
 * something to render without ever overwriting real data. Returns how many
 * rows were inserted.
 */
export const seedInboxIfEmpty = (database: InboxDatabase, now: Date = new Date()): number => {
  const existing = database.orm.select({ id: inboxItems.id }).from(inboxItems).limit(1).all()
  if (existing.length > 0) {
    return 0
  }

  const items = starterItems(now)
  database.orm.insert(inboxItems).values(items).run()
  return items.length
}
