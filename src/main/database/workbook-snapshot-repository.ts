import { and, eq, lt } from 'drizzle-orm'
import { z } from 'zod'
import { type Snapshot, type SnapshotRow, snapshotRowSchema } from '../../shared/workbook'
import { computeAnyDelta, selectBaseline } from '../workbook/delta'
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
      rows: z.array(snapshotRowSchema).parse(JSON.parse(entry.rows) as unknown),
    }))

/** Whether this source was ever captured, without parsing any stored rows. */
export const hasSnapshots = (db: WorkbookDatabase, sourcePath: string): boolean =>
  db.orm
    .select({ capturedAt: workbookSnapshots.capturedAt })
    .from(workbookSnapshots)
    .where(eq(workbookSnapshots.sourcePath, sourcePath))
    .limit(1)
    .get() !== undefined

/** Drops every snapshot for one source; the next capture is a fresh baseline. */
export const clearSnapshots = (db: WorkbookDatabase, sourcePath: string): number =>
  db.orm.delete(workbookSnapshots).where(eq(workbookSnapshots.sourcePath, sourcePath)).run().changes

/** A duplicate capture time is ignored, preserving the existing snapshot. */
export const saveSnapshotIfChanged = (
  db: WorkbookDatabase,
  capturedAt: number,
  rows: SnapshotRow[],
  sourcePath: string,
  snapshots: Snapshot[] = listSnapshots(db, sourcePath),
): boolean => {
  const previous = snapshots.at(-1)?.rows
  if (previous) {
    const delta = computeAnyDelta(previous, rows)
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
