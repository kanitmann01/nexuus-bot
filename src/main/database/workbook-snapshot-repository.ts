import { desc, lt } from 'drizzle-orm'
import { z } from 'zod'
import { type Snapshot, type WorkbookRow, workbookRowSchema } from '../../shared/workbook'
import { computeDelta, selectBaseline } from '../workbook/delta'
import type { DatabaseHandle } from './database'
import { workbookSnapshots } from './schema'

export type WorkbookDatabase = Pick<DatabaseHandle, 'orm'>

export const listSnapshots = (db: WorkbookDatabase): Snapshot[] =>
  db.orm
    .select()
    .from(workbookSnapshots)
    .orderBy(workbookSnapshots.capturedAt)
    .all()
    .map((entry) => ({
      capturedAt: entry.capturedAt,
      rows: z.array(workbookRowSchema).parse(JSON.parse(entry.rows) as unknown),
    }))

/** A duplicate capture time is ignored, preserving the existing snapshot. */
export const saveSnapshotIfChanged = (
  db: WorkbookDatabase,
  capturedAt: number,
  rows: WorkbookRow[],
): boolean => {
  const latest = db.orm
    .select()
    .from(workbookSnapshots)
    .orderBy(desc(workbookSnapshots.capturedAt))
    .limit(1)
    .get()
  if (latest) {
    const previous = z.array(workbookRowSchema).parse(JSON.parse(latest.rows) as unknown)
    const delta = computeDelta(previous, rows)
    if (!delta.added.length && !delta.removed.length && !delta.changed.length) return false
  }
  return (
    db.orm
      .insert(workbookSnapshots)
      .values({ capturedAt, rows: JSON.stringify(rows) })
      .onConflictDoNothing()
      .run().changes > 0
  )
}

/** Keep the selected baseline and all newer captures, including the sole snapshot. */
export const pruneSnapshots = (db: WorkbookDatabase, now: number): number => {
  const { snapshot } = selectBaseline(listSnapshots(db), now)
  if (!snapshot) return 0
  return db.orm
    .delete(workbookSnapshots)
    .where(lt(workbookSnapshots.capturedAt, snapshot.capturedAt))
    .run().changes
}
