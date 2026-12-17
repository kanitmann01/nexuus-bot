import {
  isMappedRow,
  type MappedRow,
  type MappedWorkbookDelta,
  type Snapshot,
  type SnapshotRow,
  WORKBOOK_ROLES,
  type WorkbookDelta,
  type WorkbookRole,
  type WorkbookRow,
} from '../../shared/workbook'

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

const ROLE_ORDER: readonly WorkbookRole[] = WORKBOOK_ROLES

/**
 * The identity of a mapped row for the delta: its five display values, in
 * role order, JSON-encoded. A separator join would collide when a cell
 * itself carries the separator (cells can contain a decoded NUL): JSON
 * array encoding is unambiguous for arbitrary cell text.
 */
export const mappedRowKey = (row: MappedRow): string =>
  JSON.stringify(ROLE_ORDER.map((role) => row[role].display))

/**
 * The most rows (baseline plus current together) the pairing pass will work
 * over. Above it the delta falls back to raw added/removed with no pairing:
 * pairing is a display convenience, never worth unbounded work. The pass
 * itself is linear either way (a queue per deal+close key, head pointer).
 */
export const MAX_PAIRING_ROWS = 100_000

/** The pairing key: deal plus close as a JSON pair (NUL-safe, like mappedRowKey). */
const pairKey = (row: MappedRow): string => JSON.stringify([row.deal.display, row.close.display])

/**
 * The multiset delta over the five mapped display values (the Agent Desk
 * core): duplicates are preserved, so a row shown twice counts twice, and
 * order is kept on both sides. For display, one removed row and one added
 * row that share the same deal and close date pair into a single changed
 * row with before and after; unmatched rows stay added or removed. Pairing
 * is one to one, first match first, in file order, in linear time: added
 * indices queue by deal+close key and pop from the head. Over
 * MAX_PAIRING_ROWS total input rows, pairing is skipped and the raw
 * added/removed lists are returned.
 */
export const computeMappedDelta = (
  previousRows: MappedRow[],
  currentRows: MappedRow[],
): MappedWorkbookDelta => {
  // Older snapshots also captured rows whose only content was in an
  // unmapped column. Ignore those on either side, including the writer's
  // equality check, so upgrading cannot invent a removal or a new capture.
  const hasValue = (row: MappedRow): boolean =>
    ROLE_ORDER.some((role) => row[role].display.trim() !== '')
  const baseline = previousRows.filter(hasValue)
  const current = currentRows.filter(hasValue)
  const countByKey = (rows: MappedRow[]): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const row of rows) counts.set(mappedRowKey(row), (counts.get(mappedRowKey(row)) ?? 0) + 1)
    return counts
  }
  const baselineCounts = countByKey(baseline)
  const currentCounts = countByKey(current)
  const common = (key: string): number =>
    Math.min(baselineCounts.get(key) ?? 0, currentCounts.get(key) ?? 0)
  const excess = (
    rows: MappedRow[],
    own: Map<string, number>,
  ): { key: string; row: MappedRow }[] => {
    const pending = new Map<string, number>()
    for (const row of rows) {
      const key = mappedRowKey(row)
      pending.set(key, (own.get(key) ?? 0) - common(key))
    }
    const out: { key: string; row: MappedRow }[] = []
    for (const row of rows) {
      const key = mappedRowKey(row)
      const left = pending.get(key) ?? 0
      if (left > 0) {
        out.push({ key, row })
        pending.set(key, left - 1)
      }
    }
    return out
  }
  const removedPool = excess(baseline, baselineCounts)
  const addedPool = excess(current, currentCounts)
  if (baseline.length + current.length > MAX_PAIRING_ROWS)
    return {
      added: addedPool.map((entry) => entry.row),
      removed: removedPool.map((entry) => entry.row),
      changed: [],
    }
  // Queue of added-pool indices per deal+close key, in file order, with a
  // head pointer so each pop is constant time (never a rescan from zero).
  const queues = new Map<string, { indexes: number[]; head: number }>()
  addedPool.forEach((added, index) => {
    const key = pairKey(added.row)
    const queue = queues.get(key)
    if (queue) queue.indexes.push(index)
    else queues.set(key, { indexes: [index], head: 0 })
  })
  const changed: MappedWorkbookDelta['changed'] = []
  const pairedAdded = new Set<number>()
  const pairedRemoved = new Set<number>()
  removedPool.forEach((removed, removedIndex) => {
    const queue = queues.get(pairKey(removed.row))
    if (!queue || queue.head >= queue.indexes.length) return
    const addedIndex = queue.indexes[queue.head]
    if (addedIndex === undefined) return
    queue.head += 1
    const added = addedPool[addedIndex]
    if (!added) return
    pairedAdded.add(addedIndex)
    pairedRemoved.add(removedIndex)
    changed.push({ before: removed.row, after: added.row })
  })
  return {
    added: addedPool.filter((_, index) => !pairedAdded.has(index)).map((entry) => entry.row),
    removed: removedPool.filter((_, index) => !pairedRemoved.has(index)).map((entry) => entry.row),
    changed,
  }
}

/**
 * The delta between two snapshot row sets of either mode, for the snapshot
 * writer's changed check. Mixed modes never compare equal: a mode switch is
 * itself a change, and the baseline is cleared before it can be compared.
 */
export const computeAnyDelta = (
  baseline: SnapshotRow[],
  current: SnapshotRow[],
): {
  added: SnapshotRow[]
  removed: SnapshotRow[]
  changed: { before: SnapshotRow; after: SnapshotRow }[]
} => {
  if (baseline.length === 0 || current.length === 0)
    return { added: current, removed: baseline, changed: [] }
  const firstBefore = baseline[0]
  const firstAfter = current[0]
  if (firstBefore && firstAfter && isMappedRow(firstBefore) && isMappedRow(firstAfter)) {
    const mappedBefore: MappedRow[] = []
    const mappedAfter: MappedRow[] = []
    for (const row of baseline) if (isMappedRow(row)) mappedBefore.push(row)
    for (const row of current) if (isMappedRow(row)) mappedAfter.push(row)
    return computeMappedDelta(mappedBefore, mappedAfter)
  }
  if (firstBefore && firstAfter && !isMappedRow(firstBefore) && !isMappedRow(firstAfter)) {
    const legacyBefore = baseline.filter((row): row is WorkbookRow => !isMappedRow(row))
    const legacyAfter = current.filter((row): row is WorkbookRow => !isMappedRow(row))
    return computeDelta(legacyBefore, legacyAfter)
  }
  return { added: current, removed: baseline, changed: [] }
}

/**
 * How far past the 24-hour edge a baseline may sit and still honestly be
 * described as covering the last 24 hours: one hourly workbook poll cycle.
 * A baseline older than that compares against a longer window than 24 hours,
 * so the brief must name the baseline time instead of claiming the window.
 */
export const BASELINE_WINDOW_TOLERANCE_MS = 3_600_000

/** State at the window edge is the newest capture at or before that instant. */
export const selectBaseline = (
  snapshots: Snapshot[],
  now: number,
): { snapshot: Snapshot | null; windowCovered: boolean } => {
  const sorted = snapshots.toSorted((a, b) => a.capturedAt - b.capturedAt)
  const baseline = sorted.findLast((snapshot) => snapshot.capturedAt <= now - DAY_MS)
  const windowCovered =
    baseline !== undefined && baseline.capturedAt >= now - DAY_MS - BASELINE_WINDOW_TOLERANCE_MS
  return { snapshot: baseline ?? sorted[0] ?? null, windowCovered }
}
