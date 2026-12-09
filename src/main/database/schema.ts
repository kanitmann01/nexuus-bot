import { sql } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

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

/**
 * Named secrets, stored only as ciphertext. `encryptedValue` is the base64 of
 * Electron safeStorage's encrypted buffer, so the OS keychain - never this
 * file - holds the key material.
 */
export const secrets = sqliteTable('secrets', {
  name: text('name').primaryKey(),
  encryptedValue: text('encrypted_value').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
})

/** Complete workbook state at a UTC epoch-millisecond capture time. */
export const workbookSnapshots = sqliteTable(
  'workbook_snapshots',
  {
    sourcePath: text('source_path').notNull(),
    capturedAt: integer('captured_at').notNull(),
    rows: text('rows').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sourcePath, table.capturedAt] })],
)

export const modelCalls = sqliteTable('model_calls', {
  id: text('id').primaryKey(),
  endpoint: text('endpoint').notNull(),
  startedAt: integer('started_at').notNull(),
  purpose: text('purpose').notNull(),
  durationMs: integer('duration_ms'),
  outcome: text('outcome').notNull(),
  requestBytes: integer('request_bytes'),
  responseBytes: integer('response_bytes'),
})

/** One committed execution per approved proposal; a replay tombstone, not a ledger. */
export const actionReceipts = sqliteTable('action_receipts', {
  proposalId: text('proposal_id').primaryKey(),
  itemId: text('item_id').notNull(),
  executedAt: integer('executed_at', { mode: 'timestamp_ms' }).notNull(),
})

export const memories = sqliteTable(
  'memories',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    content: text('content').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('active'),
    supersededBy: text('superseded_by'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    uniqueIndex('memories_content_active_unique')
      .on(table.content)
      .where(sql`${table.status} = 'active'`),
  ],
)

export type Meta = typeof meta.$inferSelect
export type NewMeta = typeof meta.$inferInsert
export type InboxItemRow = typeof inboxItems.$inferSelect
export type NewInboxItemRow = typeof inboxItems.$inferInsert
export type SecretRow = typeof secrets.$inferSelect
export type NewSecretRow = typeof secrets.$inferInsert
export type MemoryRow = typeof memories.$inferSelect
