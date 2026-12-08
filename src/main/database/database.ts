import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { type BetterSQLite3Database, drizzle } from 'drizzle-orm/better-sqlite3'
import { runMigrations } from './migrations'
import * as schema from './schema'

export const DATABASE_FILE_NAME = 'nexuus.db'

export interface DatabaseHandle {
  readonly orm: BetterSQLite3Database<typeof schema>
  readonly sqlite: Database.Database
  close(): void
}

/**
 * Opens (creating when missing) the app database inside `dataDirectory`,
 * enables WAL and foreign keys, then brings the schema up to date. The caller
 * owns the handle and must close it.
 */
export const openDatabase = (dataDirectory: string): DatabaseHandle => {
  mkdirSync(dataDirectory, { recursive: true })
  const sqlite = new Database(join(dataDirectory, DATABASE_FILE_NAME))

  try {
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('foreign_keys = ON')
    runMigrations(sqlite)
  } catch (error) {
    sqlite.close()
    throw error
  }

  return {
    orm: drizzle(sqlite, { schema }),
    sqlite,
    close: () => {
      sqlite.close()
    },
  }
}
