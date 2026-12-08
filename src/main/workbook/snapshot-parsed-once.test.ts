// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { readWorkbookDelta } from './workbook-delta-service'

/*
 * Contract pinned by this file (issue #112, criterion 3):
 *  - One briefing read (`readWorkbookDelta`) runs `JSON.parse` on each stored snapshot's serialised
 *    rows AT MOST ONCE. The seam is `JSON.parse` itself, filtered to the exact `rows` text of the
 *    stored snapshots, so it holds however the builder restructures the repository
 *    (`listSnapshots` x3 + `saveSnapshotIfChanged` today: every snapshot is parsed 3 times and the
 *    newest 4 times, so these tests are RED now).
 *  - The result of such a read is byte-for-byte what it was before (positive test, GREEN now).
 *
 * Only public behaviour is used: no new symbol is imported. `readWorkbookDelta` is awaited so it
 * may be async. Zod validation of the parsed rows is deliberately not counted (the issue says
 * "JSON.parse of the same serialised delta").
 */

const HOUR_MS = 3_600_000
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HEADER = 'id,text,amount_cents,updated_at'
const TS = '2026-03-01T00:00:00Z'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const handle of openHandles.splice(0)) handle.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const csv = (...lines: string[]): string => `${[HEADER, ...lines].join('\n')}\n`
const line = (id: string, amount: number): string => `${id},text ${id},${amount},${TS}`

const row = (id: string, amount: number) => ({
  id,
  text: `text ${id}`,
  amountCents: String(amount),
  updatedAt: TS,
})

const setup = () => {
  const db = openDatabase(freshDirectory('nexuus-parsed-once-db-'))
  openHandles.push(db)
  const directory = freshDirectory('nexuus-parsed-once-source-')
  const write = (content: string): void => writeFileSync(join(directory, 'workbook.csv'), content)
  const read = (now: number) => readWorkbookDelta({ db, dataSourcePath: directory, now })
  const storedTexts = (): string[] =>
    (db.sqlite.prepare('SELECT rows FROM workbook_snapshots').all() as { rows: string }[]).map(
      (entry) => entry.rows,
    )
  return { db, write, read, storedTexts }
}

/** Seeds a baseline (T0) and three newer snapshots; none is pruned (no snapshot is 24h old yet). */
const seedBaselineAndThreeNewer = async (ctx: ReturnType<typeof setup>): Promise<void> => {
  ctx.write(csv(line('a', 1), line('b', 2), line('c', 3)))
  await ctx.read(T0)
  ctx.write(csv(line('a', 1), line('b', 2), line('c', 3), line('d', 4)))
  await ctx.read(T0 + 2 * HOUR_MS)
  ctx.write(csv(line('a', 10), line('b', 2), line('d', 4)))
  await ctx.read(T0 + 3 * HOUR_MS)
  ctx.write(csv(line('a', 10), line('b', 2), line('d', 4), line('e', 5)))
  await ctx.read(T0 + 4 * HOUR_MS)
}

/** Runs `read` with `JSON.parse` spied; returns how often each stored snapshot text was parsed. */
const measureSnapshotParses = async (
  ctx: ReturnType<typeof setup>,
  read: () => unknown,
): Promise<Map<string, number>> => {
  const before = new Set(ctx.storedTexts())
  const counts = new Map<string, number>()
  const original = JSON.parse
  const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
    if (typeof text === 'string') counts.set(text, (counts.get(text) ?? 0) + 1)
    return original(text, reviver)
  })
  try {
    await read()
  } finally {
    spy.mockRestore()
  }
  // Only count texts that are (or were, before pruning) real stored snapshots.
  const known = new Set([...before, ...ctx.storedTexts()])
  return new Map([...counts].filter(([text]) => known.has(text)))
}

describe('a briefing read parses each stored snapshot at most once', () => {
  it('parses each of a baseline and three newer snapshots at most once', async () => {
    const ctx = setup()
    await seedBaselineAndThreeNewer(ctx)
    ctx.write(csv(line('a', 10), line('b', 22), line('e', 5), line('f', 6)))

    const counts = await measureSnapshotParses(ctx, () => ctx.read(T0 + 25 * HOUR_MS))

    expect(counts.size).toBeGreaterThan(0) // the spy really observed the snapshot parses
    expect(Math.max(...counts.values())).toBe(1)
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(4)
  })

  it('parses at most once when the workbook is unchanged (nothing new is stored)', async () => {
    const ctx = setup()
    await seedBaselineAndThreeNewer(ctx)
    // Identical to the newest snapshot, so no snapshot is saved.
    ctx.write(csv(line('a', 10), line('b', 2), line('d', 4), line('e', 5)))

    const counts = await measureSnapshotParses(ctx, () => ctx.read(T0 + 25 * HOUR_MS))

    expect(ctx.storedTexts()).toHaveLength(4)
    expect(counts.size).toBeGreaterThan(0)
    expect(Math.max(...counts.values())).toBe(1)
  })

  it('parses at most once per snapshot when older snapshots are pruned by the same read', async () => {
    const ctx = setup()
    await seedBaselineAndThreeNewer(ctx)
    ctx.write(csv(line('z', 9)))

    // now - 24h = T0 + 76h: the baseline becomes the T0 + 4h snapshot and the three older ones go.
    const counts = await measureSnapshotParses(ctx, () => ctx.read(T0 + 100 * HOUR_MS))

    expect(listSnapshots(ctx.db).map((s) => s.capturedAt)).toEqual([
      T0 + 4 * HOUR_MS,
      T0 + 100 * HOUR_MS,
    ])
    expect(Math.max(...counts.values())).toBe(1)
  })

  it('parses at most once on the very first read (only the snapshot it just stored can be parsed)', async () => {
    const ctx = setup()
    ctx.write(csv(line('a', 1)))

    const counts = await measureSnapshotParses(ctx, () => ctx.read(T0))

    expect([...counts.values()].every((n) => n <= 1)).toBe(true)
  })
})

describe('the delta of a read with a baseline and three newer snapshots is unchanged', () => {
  it('diffs against the state 24h ago and stores the new snapshot', async () => {
    const ctx = setup()
    await seedBaselineAndThreeNewer(ctx)
    ctx.write(csv(line('a', 10), line('b', 22), line('e', 5), line('f', 6)))

    const result = await ctx.read(T0 + 25 * HOUR_MS)

    // Baseline = newest snapshot with capturedAt <= now - 24h = T0 + 1h, i.e. the T0 snapshot
    // {a: 1, b: 2, c: 3}; the three newer snapshots must not influence the diff.
    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: true,
      delta: {
        added: [row('e', 5), row('f', 6)],
        removed: [row('c', 3)],
        changed: [
          { before: row('a', 1), after: row('a', 10) },
          { before: row('b', 2), after: row('b', 22) },
        ],
      },
    })
    expect(listSnapshots(ctx.db).map((s) => s.capturedAt)).toEqual([
      T0,
      T0 + 2 * HOUR_MS,
      T0 + 3 * HOUR_MS,
      T0 + 4 * HOUR_MS,
      T0 + 25 * HOUR_MS,
    ])
    expect(listSnapshots(ctx.db)[4]?.rows).toEqual([
      row('a', 10),
      row('b', 22),
      row('e', 5),
      row('f', 6),
    ])
  })

  it('returns the same delta for an unchanged workbook and stores no snapshot', async () => {
    const ctx = setup()
    await seedBaselineAndThreeNewer(ctx)
    ctx.write(csv(line('a', 10), line('b', 2), line('d', 4), line('e', 5)))

    const result = await ctx.read(T0 + 25 * HOUR_MS)

    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: true,
      delta: {
        added: [row('d', 4), row('e', 5)],
        removed: [row('c', 3)],
        changed: [{ before: row('a', 1), after: row('a', 10) }],
      },
    })
    expect(listSnapshots(ctx.db)).toHaveLength(4)
  })

  it('selects the newest eligible baseline and prunes older ones, as before', async () => {
    const ctx = setup()
    await seedBaselineAndThreeNewer(ctx)
    ctx.write(csv(line('z', 9)))

    const result = await ctx.read(T0 + 100 * HOUR_MS)

    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0 + 4 * HOUR_MS,
      windowCovered: true,
      delta: {
        added: [row('z', 9)],
        removed: [row('a', 10), row('b', 2), row('d', 4), row('e', 5)],
        changed: [],
      },
    })
  })
})
