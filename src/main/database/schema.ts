import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * The Drizzle schema for the app's local SQLite database. Only the bookkeeping
 * table exists for now; the real stores arrive in later tickets.
 */
export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
})

export type Meta = typeof meta.$inferSelect
export type NewMeta = typeof meta.$inferInsert
