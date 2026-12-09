import { eq } from 'drizzle-orm'
import type { DatabaseHandle } from '../database/database'
import { mailHandledThreads } from '../database/schema'

/**
 * The mail store's handled-thread markers, ported from the legacy mail store.
 *
 * One table, `handled_threads` in the legacy schema: a thread name and when it
 * was marked handled. Messages themselves are never stored - they are re-read
 * from their source on every poll - so this is the only mail state that has to
 * survive a restart. Mail is Outlook only: a Power Automate flow syncs it into
 * OneDrive or a chosen folder, and the store knows nothing about that folder,
 * Graph or any connector - whoever ingests the synced files names a thread.
 *
 * Schema creation is the migration's job, so there is no `ensure_schema` call
 * on every open: the migrator runs on every database open and is idempotent.
 */

/** Only the ORM is needed; tests can pass a handle without a real file. */
export type MailDatabase = Pick<DatabaseHandle, 'orm'>

/** Epoch-seconds clock, injected so a marker's time is deterministic in tests. */
export type MailClock = () => number

/**
 * Mark one thread handled at the clock's time.
 *
 * Marking twice keeps the first timestamp: when it was decided is history, not
 * state to churn. The clock runs once per call, as in Python; the
 * insert-or-ignore statement cannot raise a duplicate-key error.
 */
export const markHandled = (database: MailDatabase, thread: string, clock: MailClock): void => {
  database.orm
    .insert(mailHandledThreads)
    .values({ thread, handledTs: clock() })
    .onConflictDoNothing({ target: mailHandledThreads.thread })
    .run()
}

/** Every thread ever marked handled, as a set of thread names. */
export const handled = (database: MailDatabase): Set<string> => {
  const rows = database.orm
    .select({ thread: mailHandledThreads.thread })
    .from(mailHandledThreads)
    .all()
  return new Set(rows.map((row) => row.thread))
}

/**
 * When this thread was marked handled, or null when it never was.
 *
 * A timestamp of 0 is a real marker, so callers compare against null rather
 * than testing truthiness.
 */
export const handledTs = (database: MailDatabase, thread: string): number | null => {
  const row = database.orm
    .select({ handledTs: mailHandledThreads.handledTs })
    .from(mailHandledThreads)
    .where(eq(mailHandledThreads.thread, thread))
    .get()
  return row?.handledTs ?? null
}

/** Whether this thread carries a handled marker. */
export const isHandled = (database: MailDatabase, thread: string): boolean =>
  handledTs(database, thread) !== null
