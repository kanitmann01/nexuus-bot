import { randomUUID } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'

/** The synchronous connection the digest store runs on (raw SQL, one transaction at a time). */
export type DigestSqlite = Pick<BetterSqlite3.Database, 'prepare' | 'transaction'>

export interface StoredDigest {
  readonly day: string
  readonly writtenAt: number
  readonly text: string
}

interface DigestRow {
  readonly day: string
  readonly written_at: number
  readonly text: string
}

/** The one digest the store holds, or null before the first one is written. */
export const getLatestDigest = (sqlite: DigestSqlite): StoredDigest | null => {
  const row = sqlite
    .prepare('SELECT day, written_at, text FROM agent_digest ORDER BY id DESC LIMIT 1')
    .get() as DigestRow | undefined
  if (row === undefined) return null
  return { day: row.day, writtenAt: row.written_at, text: row.text }
}

/**
 * Replace whatever the store holds with one row, in one transaction: the
 * DELETE clears the previous digest (yesterday's, or this pass rerun) and
 * the INSERT lands the new one, so a reader never sees an empty store that
 * has digested before. A failing write throws and leaves the old row intact.
 */
export const saveDigest = (
  sqlite: DigestSqlite,
  input: { readonly day: string; readonly text: string; readonly writtenAt: number },
): void => {
  const replace = sqlite.transaction(() => {
    sqlite.prepare('DELETE FROM agent_digest').run()
    sqlite
      .prepare('INSERT INTO agent_digest (id, day, written_at, text) VALUES (?, ?, ?, ?)')
      .run(randomUUID(), input.day, input.writtenAt, input.text)
  })
  replace()
}

/**
 * Changes since `sinceMs`: feedback (decision) rows plus non-routine
 * activity rows strictly after the instant. Only action names come back
 * (at most three distinct, newest first); targets and content are never
 * read into the result, so no mail subject, sender, path or body can
 * enter a digest built from this.
 */
export const countTrailChangesSince = (
  sqlite: DigestSqlite,
  sinceMs: number,
): { readonly count: number; readonly actions: readonly string[] } => {
  const feedback = sqlite
    .prepare('SELECT count(*) AS count FROM feedback_events WHERE created_at > ?')
    .get(sinceMs) as { readonly count: number }
  const activity = sqlite
    .prepare('SELECT count(*) AS count FROM activity_events WHERE ts > ? AND routine = 0')
    .get(sinceMs) as { readonly count: number }
  const rows = sqlite
    .prepare(
      `SELECT action, ts FROM (
         SELECT action, created_at AS ts FROM feedback_events WHERE created_at > ?
         UNION ALL
         SELECT action, ts FROM activity_events WHERE ts > ? AND routine = 0
       )
       ORDER BY ts DESC`,
    )
    .all(sinceMs, sinceMs) as { readonly action: string }[]
  const actions: string[] = []
  for (const row of rows) {
    if (!actions.includes(row.action)) actions.push(row.action)
    if (actions.length >= 3) break
  }
  return { count: feedback.count + activity.count, actions }
}
