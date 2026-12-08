import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * The Drizzle schema for the app's local SQLite database.
 */
export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
})

/**
 * Messages and requests waiting for the user. Mirrors the legacy Python app's
 * `inbox` store, kept as a flat list of items with a local read flag.
 */
export const inboxItems = sqliteTable('inbox_items', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  source: text('source').notNull(),
  receivedAt: integer('received_at', { mode: 'timestamp_ms' }).notNull(),
  read: integer('read', { mode: 'boolean' }).notNull().default(false),
})

export type Meta = typeof meta.$inferSelect
export type NewMeta = typeof meta.$inferInsert
export type InboxItemRow = typeof inboxItems.$inferSelect
export type NewInboxItemRow = typeof inboxItems.$inferInsert
