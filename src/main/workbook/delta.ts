import type { Snapshot, WorkbookDelta, WorkbookRow } from '../../shared/workbook'

const DAY_MS = 86_400_000

/** Compare Unicode code points, rather than locale ordering or UTF-16 code units. */
const compareIds = (a: string, b: string): number => {
  const left = Array.from(a, (char) => char.codePointAt(0) ?? 0)
  const right = Array.from(b, (char) => char.codePointAt(0) ?? 0)
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0)
    if (difference !== 0) return difference
  }
  return left.length - right.length
}

/** Identity is id; canonical equality is exact string equality for every non-id field. */
export const computeDelta = (baseline: WorkbookRow[], current: WorkbookRow[]): WorkbookDelta => {
  const before = new Map(baseline.map((row) => [row.id, row]))
  const after = new Map(current.map((row) => [row.id, row]))
  const added = current
    .filter((row) => !before.has(row.id))
    .toSorted((a, b) => compareIds(a.id, b.id))
  const removed = baseline
    .filter((row) => !after.has(row.id))
    .toSorted((a, b) => compareIds(a.id, b.id))
  const changed = current
    .flatMap((row) => {
      const original = before.get(row.id)
      if (
        !original ||
        (original.text === row.text &&
          original.amountCents === row.amountCents &&
          original.updatedAt === row.updatedAt)
      )
        return []
      return [{ before: original, after: row }]
    })
    .toSorted((a, b) => compareIds(a.after.id, b.after.id))
  return { added, removed, changed }
}

/** State at the window edge is the newest capture at or before that instant. */
export const selectBaseline = (
  snapshots: Snapshot[],
  now: number,
): { snapshot: Snapshot | null; windowCovered: boolean } => {
  const sorted = snapshots.toSorted((a, b) => a.capturedAt - b.capturedAt)
  const baseline = sorted.findLast((snapshot) => snapshot.capturedAt <= now - DAY_MS)
  return { snapshot: baseline ?? sorted[0] ?? null, windowCovered: baseline !== undefined }
}
