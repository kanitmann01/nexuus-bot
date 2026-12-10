import { and, eq, lt } from 'drizzle-orm'
import { z } from 'zod'
import { type Snapshot, type WorkbookRow, workbookRowSchema } from '../../shared/workbook'
import { computeDelta, selectBaseline } from '../workbook/delta'
import type { DatabaseHandle } from './database'
import { workbookSnapshots } from './schema'

export type WorkbookDatabase = Pick<DatabaseHandle, 'orm'>

export const listSnapshots = (db: WorkbookDatabase, sourcePath: string): Snapshot[] =>
  db.orm
    .select()
    .from(workbookSnapshots)
    .where(eq(workbookSnapshots.sourcePath, sourcePath))
    .orderBy(workbookSnapshots.capturedAt)
    .all()
    .map((entry) => ({
      capturedAt: entry.capturedAt,
      rows: z.array(workbookRowSchema).parse(JSON.parse(entry.rows) as unknown),
    }))

/** Whether this source was ever captured, without parsing any stored rows. */
export const hasSnapshots = (db: WorkbookDatabase, sourcePath: string): boolean =>
  db.orm
    .select({ capturedAt: workbookSnapshots.capturedAt })
    .from(workbookSnapshots)
    .where(eq(workbookSnapshots.sourcePath, sourcePath))
    .limit(1)
    .get() !== undefined

/** A duplicate capture time is ignored, preserving the existing snapshot. */
export const saveSnapshotIfChanged = (
  db: WorkbookDatabase,
  capturedAt: number,
  rows: WorkbookRow[],
  sourcePath: string,
  snapshots: Snapshot[] = listSnapshots(db, sourcePath),
): boolean => {
  const previous = snapshots.at(-1)?.rows
  if (previous) {
    const delta = computeDelta(previous, rows)
    if (!delta.added.length && !delta.removed.length && !delta.changed.length) return false
  }
  return (
    db.orm
      .insert(workbookSnapshots)
      .values({ sourcePath, capturedAt, rows: JSON.stringify(rows) })
      .onConflictDoNothing()
      .run().changes > 0
  )
}

/** Keep the selected baseline and all newer captures, including the sole snapshot. */
export const pruneSnapshots = (
  db: WorkbookDatabase,
  now: number,
  sourcePath: string,
  snapshots: Snapshot[] = listSnapshots(db, sourcePath),
): number => {
  const { snapshot } = selectBaseline(snapshots, now)
  if (!snapshot) return 0
  return db.orm
    .delete(workbookSnapshots)
    .where(
      and(
        eq(workbookSnapshots.sourcePath, sourcePath),
        lt(workbookSnapshots.capturedAt, snapshot.capturedAt),
      ),
    )
    .run().changes
}
