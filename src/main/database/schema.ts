import { sql } from 'drizzle-orm'
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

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
    /** JSON array of feedback event ids the belief was generalised from. */
    evidence: text('evidence'),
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

/**
 * What Kanit did with a proposed action - the event, never the belief the agent
 * later forms from it. Kept as its own ledger so a conclusion can cite these
 * rows instead of replaying them, and content is never stored.
 */
export const feedbackEvents = sqliteTable(
  'feedback_events',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    action: text('action').notNull(),
    itemId: text('item_id').notNull(),
    proposalId: text('proposal_id').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('feedback_events_action_item_idx').on(table.action, table.itemId)],
)

/**
 * The calendar bridge's checkbox state, one row per subtask position. Ports the
 * legacy calendar store's `checks` table: `idx` is the subtask's position, so the
 * state follows position when a breakdown is regenerated in a different order.
 */
export const calendarChecks = sqliteTable(
  'calendar_checks',
  {
    eventId: text('event_id').notNull(),
    idx: integer('idx').notNull(),
    checked: integer('checked', { mode: 'boolean' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.idx] })],
)

/**
 * The calendar breakdown cache, one JSON payload per cache key, so a poll never
 * re-asks the model for a breakdown it already has.
 */
export const calendarBreakdowns = sqliteTable('calendar_breakdowns', {
  cacheKey: text('cache_key').primaryKey(),
  payload: text('payload').notNull(),
})

/**
 * The calendar bridge's small pieces of state (the chosen calendar file and the
 * one-shot arrival flag). Separate from the app's `meta` settings table because
 * the legacy store owned its own key/value file.
 */
export const calendarMeta = sqliteTable('calendar_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

/**
 * The local onboarding funnel: one row per milestone, with a closed property
 * set. There is deliberately no column for prompt text, answer text, a file
 * name or path, a secret or an email address.
 */
export const onboardingEvents = sqliteTable(
  'onboarding_events',
  {
    id: text('id').primaryKey(),
    schemaVersion: integer('schema_version').notNull(),
    ts: integer('ts').notNull(),
    sessionId: text('session_id').notNull(),
    eventName: text('event_name').notNull(),
    stepId: text('step_id').notNull(),
    properties: text('properties').notNull().default('{}'),
  },
  (table) => [index('onboarding_events_event_name_idx').on(table.eventName)],
)

/**
 * The mail store's handled-thread markers, one row per thread. Ports the legacy
 * mail store's `handled_threads` table: only the marker and when it was decided
 * are kept, because messages are re-read from their source on every poll.
 */
export const mailHandledThreads = sqliteTable('mail_handled_threads', {
  thread: text('thread').primaryKey(),
  handledTs: real('handled_ts').notNull(),
})

/**
 * The single local profile. Only the salt and scrypt verifier are stored; the
 * passphrase itself never reaches the database or the renderer.
 */
export const localProfile = sqliteTable('local_profile', {
  id: integer('id').primaryKey(),
  salt: text('salt').notNull(),
  verifier: text('verifier').notNull(),
  cost: integer('cost').notNull(),
  blockSize: integer('block_size').notNull(),
  parallelization: integer('parallelization').notNull(),
  keyLength: integer('key_length').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
})

export type Meta = typeof meta.$inferSelect
export type NewMeta = typeof meta.$inferInsert
export type InboxItemRow = typeof inboxItems.$inferSelect
export type NewInboxItemRow = typeof inboxItems.$inferInsert
export type SecretRow = typeof secrets.$inferSelect
export type NewSecretRow = typeof secrets.$inferInsert
export type MemoryRow = typeof memories.$inferSelect
export type FeedbackEventRow = typeof feedbackEvents.$inferSelect
export type OnboardingEventRow = typeof onboardingEvents.$inferSelect
export type LocalProfileRow = typeof localProfile.$inferSelect
