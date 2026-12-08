import { eq } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { listInboxItems } from '../../src/main/database/inbox-repository.ts'
import type * as schema from '../../src/main/database/schema.ts'
import { meta } from '../../src/main/database/schema.ts'
import { HarnessError } from './corpus.ts'
import type { TargetRegistry } from './runner.ts'

/**
 * Corpus targets backed by real TypeScript stores.
 *
 * The shadow run points these at a database built from a COPY of a legacy data
 * folder, so the ports are exercised on real rows instead of fixtures. The
 * legacy (oracle) side answers the same target names from the copied stores:
 * `inbox.list` projects cards the way `inbox_items` stores them, and `meta.get`
 * reads the raw setting the `meta` table mirrors.
 */

/** Only the ORM is needed, so a shadow database needs no Electron code. */
export interface StoreDatabase {
  readonly orm: BetterSQLite3Database<typeof schema>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The registry entries added when a shadow database is present. */
export const createStoreTargets = (database: StoreDatabase): TargetRegistry => ({
  'inbox.list': (input) => {
    const items = listInboxItems(database)
    if (isRecord(input) && typeof input.limit === 'number') {
      const limit = input.limit
      if (Number.isInteger(limit) && limit >= 0) {
        // listInboxItems is newest first, so this is the same newest-N bound
        // the oracle applies after its own projection.
        return items.slice(0, limit)
      }
    }
    return items
  },
  'meta.get': (input) => {
    if (!isRecord(input) || typeof input.key !== 'string') {
      throw new HarnessError('meta.get needs {"key": string}')
    }
    const row = database.orm.select().from(meta).where(eq(meta.key, input.key)).get()
    return row === undefined ? null : row.value
  },
})
