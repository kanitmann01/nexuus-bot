import { createHash } from 'node:crypto'
import type BetterSqlite3 from 'better-sqlite3'
import journal from './migrations/meta/_journal.json'

/**
 * The generated SQL migrations are imported as strings so the whole migration
 * set is bundled into `out/main`. The packaged app ships only `out/**`, so it
 * can never read a `drizzle/` folder from disk at runtime.
 */
const migrationSql = import.meta.glob<string>('./migrations/*.sql', {
  eager: true,
  query: '?raw',
  import: 'default',
})

interface JournalEntry {
  readonly idx: number
  readonly when: number
  readonly tag: string
}

interface Migration {
  readonly hash: string
  readonly createdAt: number
  readonly sql: string
}

const MIGRATIONS_TABLE = '__drizzle_migrations'

const loadMigrations = (): readonly Migration[] =>
  (journal.entries as readonly JournalEntry[])
    .toSorted((a, b) => a.when - b.when || a.idx - b.idx)
    .map((entry) => {
      const sql = migrationSql[`./migrations/${entry.tag}.sql`]
      if (sql === undefined) {
        throw new Error(`Missing SQL for migration ${entry.tag}`)
      }
      return {
        hash: createHash('sha256').update(sql).digest('hex'),
        createdAt: entry.when,
        sql,
      }
    })

const ensureMigrationsTable = (sqlite: BetterSqlite3.Database): void => {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `)
}

const lastAppliedAt = (sqlite: BetterSqlite3.Database): number => {
  const row = sqlite
    .prepare(`SELECT created_at FROM ${MIGRATIONS_TABLE} ORDER BY created_at DESC LIMIT 1`)
    .get() as { created_at: number } | undefined
  return row?.created_at ?? -1
}

/**
 * Applies every migration that has not been recorded yet, in order, each one in
 * its own transaction. Re-running is a no-op because applied migrations are
 * tracked by their journal timestamp in `__drizzle_migrations`.
 */
export const runMigrations = (sqlite: BetterSqlite3.Database): void => {
  ensureMigrationsTable(sqlite)
  const applied = lastAppliedAt(sqlite)
  const record = sqlite.prepare(`INSERT INTO ${MIGRATIONS_TABLE} (hash, created_at) VALUES (?, ?)`)

  for (const migration of loadMigrations()) {
    if (migration.createdAt <= applied) {
      continue
    }
    sqlite.transaction(() => {
      for (const statement of migration.sql.split('--> statement-breakpoint')) {
        const trimmed = statement.trim()
        if (trimmed.length > 0) {
          sqlite.exec(trimmed)
        }
      }
      record.run(migration.hash, migration.createdAt)
    })()
  }
}
