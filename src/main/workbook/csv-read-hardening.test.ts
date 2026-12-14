// @vitest-environment node
import {
  closeSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { briefSchema } from '../../shared/brief'
import type { WorkbookRow } from '../../shared/workbook'
import { composeBrief } from '../brief/compose-brief'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { handleWorkbookDelta } from '../ipc'
import { WorkbookParseError } from './csv-workbook'
import { MAX_WORKBOOK_BYTES, readWorkbookDelta, WorkbookDeltaError } from './workbook-delta-service'

// Issue #112 (D45, D61): the synchronous workbook read has a byte ceiling, follows symlinks by
// `stat`, and parses each stored snapshot at most once per read.

const HEADER = 'id,text,amount_cents,updated_at'
const TS = '2026-03-01T00:00:00Z'
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HOUR_MS = 3_600_000
const MB = 1024 * 1024

// Shared scaffold: one temp-dir/DB factory, cleaned up after every test.
const directories: string[] = []
const handles: DatabaseHandle[] = []
const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-hardening-'))
  directories.push(directory)
  return directory
}
const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory())
  handles.push(handle)
  return handle
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const ceilingBytes = (): number => MAX_WORKBOOK_BYTES

/** A valid one-row workbook of exactly `bytes` bytes (ASCII padding in the text field). */
const workbookOfExactSize = (bytes: number): string => {
  const prefix = `${HEADER}\na,`
  const suffix = `,1,${TS}\n`
  const content = `${prefix}${'x'.repeat(bytes - prefix.length - suffix.length)}${suffix}`
  if (Buffer.byteLength(content) !== bytes) throw new Error('size helper is wrong')
  return content
}

/** A sparse file of `bytes` zero bytes: no disk use, and any real read/parse of it is expensive. */
const writeSparseFile = (path: string, bytes: number): void => {
  const fd = openSync(path, 'w')
  try {
    ftruncateSync(fd, bytes)
  } finally {
    closeSync(fd)
  }
}

const sourceWith = (content: string): string => {
  const directory = freshDirectory()
  writeFileSync(join(directory, 'workbook.csv'), content)
  return directory
}
const sparseSource = (bytes: number): string => {
  const directory = freshDirectory()
  writeSparseFile(join(directory, 'workbook.csv'), bytes)
  return directory
}
const read = (db: DatabaseHandle, dataSourcePath: string, now = T0) =>
  readWorkbookDelta({ db, dataSourcePath, now })
const tooLarge = expect.objectContaining({ code: 'file_too_large' })

describe('the workbook CSV byte ceiling', () => {
  it('is a documented, exported constant of a sensible size', () => {
    // pins: the ceiling stays a safe integer between a 50k-row workbook (~3 MB) and 100 MB
    expect(Number.isSafeInteger(ceilingBytes())).toBe(true)
    expect(ceilingBytes()).toBeGreaterThanOrEqual(4 * MB)
    expect(ceilingBytes()).toBeLessThanOrEqual(100 * MB)
  })

  it('reads a file of exactly the ceiling normally', async () => {
    // pins: the limit is inclusive; a ceiling-sized file is not rejected
    const db = freshDatabase()
    const directory = sourceWith(workbookOfExactSize(ceilingBytes()))

    expect(await read(db, directory)).toEqual({
      status: 'no-baseline',
      baselineCapturedAt: null,
      windowCovered: false,
      delta: { added: [], removed: [], changed: [] },
    })
    expect(listSnapshots(db, resolve(directory))).toHaveLength(1)
    expect((listSnapshots(db, resolve(directory))[0]?.rows[0] as WorkbookRow | undefined)?.id).toBe(
      'a',
    )
  })

  it('rejects a file one byte over the ceiling with a typed error', async () => {
    // pins: valid CSV one byte over is rejected as file_too_large and nothing is stored
    const db = freshDatabase()
    const directory = sourceWith(workbookOfExactSize(ceilingBytes() + 1))

    await expect(read(db, directory)).rejects.toThrow(WorkbookDeltaError)
    await expect(read(db, directory)).rejects.toThrow(tooLarge)
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('distinguishes the ceiling error from every parse and missing-file failure', async () => {
    // pins: the over-size error is never a WorkbookParseError nor invalid_csv/file_missing/no_data_source
    const directory = sourceWith(workbookOfExactSize(ceilingBytes() + 1))
    const run = () => read(freshDatabase(), directory)

    await expect(run()).rejects.not.toThrow(WorkbookParseError)
    await expect(run()).rejects.toThrow(WorkbookDeltaError)
    for (const other of ['invalid_csv', 'file_missing', 'no_data_source']) {
      await expect(run()).rejects.not.toThrow(expect.objectContaining({ code: other }))
    }
  })

  it('rejects an over-size file even when its content is not valid CSV (size wins)', async () => {
    // pins: the size check runs before parsing
    await expect(read(freshDatabase(), sparseSource(ceilingBytes() + 1))).rejects.toThrow(tooLarge)
  })

  it('rejects a 200 MB file quickly, without parsing or buffering it', async () => {
    // pins: an over-size file is rejected before it is read, not after
    const db = freshDatabase()
    const directory = sparseSource(200 * MB)

    const started = performance.now()
    await expect(read(db, directory)).rejects.toThrow(tooLarge)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('keeps existing snapshots untouched when a later read is over the ceiling', async () => {
    // pins: a rejected read neither writes nor prunes the snapshot table
    const db = freshDatabase()
    const directory = sourceWith(`${HEADER}\na,one,1,${TS}\n`)
    await read(db, directory)
    const before = listSnapshots(db, resolve(directory))
    writeFileSync(join(directory, 'workbook.csv'), workbookOfExactSize(ceilingBytes() + 1))

    await expect(read(db, directory, T0 + 100 * HOUR_MS)).rejects.toThrow(tooLarge)
    expect(listSnapshots(db, resolve(directory))).toEqual(before)
  })

  it('composeBrief reports the existing invalid status, which still satisfies the brief schema', () => {
    // pins: the brief keeps its existing `invalid` shape for the new error code (no renderer change)
    const brief = composeBrief({
      workbook: { ok: false, code: 'file_too_large' },
      inbox: [],
      dataSourcePath: 'data-source-folder',
      now: T0,
    })

    expect(brief.workbook).toEqual({
      status: 'invalid',
      expectedPath: join('data-source-folder', 'workbook.csv'),
    })
    expect(briefSchema.safeParse(brief).success).toBe(true)
  })

  it('workbook:delta maps it to the existing WORKBOOK_INVALID code, not a new or undefined one', async () => {
    // pins: IPC maps file_too_large to WORKBOOK_INVALID with a message
    const appFileUrl = pathToFileURL('/app/out/renderer/index.html').toString()

    expect(
      await handleWorkbookDelta({
        senderUrl: appFileUrl,
        payload: {},
        navigationTargets: { appFileUrl, devServerUrl: undefined },
        readWorkbookDelta: () => read(freshDatabase(), sparseSource(ceilingBytes() + 1)),
      }),
    ).toEqual({ ok: false, error: { code: 'WORKBOOK_INVALID', message: expect.any(String) } })
  })
})

const canSymlink = ((): boolean => {
  const probe = mkdtempSync(join(tmpdir(), 'nexuus-symlink-probe-'))
  try {
    writeFileSync(join(probe, 'target'), 'x')
    symlinkSync(join(probe, 'target'), join(probe, 'link'))
    return true
  } catch {
    return false
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})()

describe.skipIf(!canSymlink)('a symlinked workbook.csv', () => {
  const CONTENT = `${HEADER}\na,one,100,${TS}\nb,"two, 2",-5,2026-03-01T01:00:00Z\n`
  /** A real file in its own directory, so the link and its target are different places. */
  const targetWith = (write: (path: string) => void): string => {
    const target = join(freshDirectory(), 'real.csv')
    write(target)
    return target
  }
  const sourceLinkedTo = (target: string): string => {
    const directory = freshDirectory()
    symlinkSync(target, join(directory, 'workbook.csv'))
    return directory
  }

  it('is followed when it points at a normal file', async () => {
    // pins: a link to a normal file reads exactly like the file
    const db = freshDatabase()
    const directory = sourceLinkedTo(targetWith((p) => writeFileSync(p, CONTENT)))

    expect((await read(db, directory)).status).toBe('no-baseline')
    expect(listSnapshots(db, resolve(directory))).toEqual([
      {
        capturedAt: T0,
        rows: [
          { id: 'a', text: 'one', amountCents: '100', updatedAt: TS },
          { id: 'b', text: 'two, 2', amountCents: '-5', updatedAt: '2026-03-01T01:00:00Z' },
        ],
      },
    ])
  })

  it('reads the target afresh each time (edits to the target show up in the delta)', async () => {
    // pins: the link is not cached; later edits to the target reach the delta
    const target = targetWith((p) => writeFileSync(p, CONTENT))
    const directory = sourceLinkedTo(target)
    const db = freshDatabase()
    await read(db, directory)
    writeFileSync(target, `${CONTENT}c,three,7,2026-03-02T00:00:00Z\n`)

    expect(
      ((await read(db, directory, T0 + 25 * HOUR_MS)).delta.added as WorkbookRow[]).map(
        (row) => row.id,
      ),
    ).toEqual(['c'])
  })

  it('is followed when the data folder itself is a symlink', async () => {
    // pins: a symlinked data folder resolves like a real one
    const link = join(freshDirectory(), 'data')
    symlinkSync(sourceWith(CONTENT), link, 'dir')
    const db = freshDatabase()

    expect((await read(db, link)).status).toBe('no-baseline')
    expect(listSnapshots(db, resolve(link))[0]?.rows).toHaveLength(2)
  })

  it('applies the byte ceiling to the target: a link to an over-ceiling file is rejected', async () => {
    // pins: stat, not lstat; a link cannot bypass the ceiling (lstat reports the link's tiny size)
    const db = freshDatabase()
    const target = targetWith((p) => writeSparseFile(p, ceilingBytes() + 1))
    const directory = sourceLinkedTo(target)

    await expect(read(db, directory)).rejects.toThrow(WorkbookDeltaError)
    await expect(read(db, directory)).rejects.toThrow(tooLarge)
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('still reads a link whose target is exactly at the ceiling', async () => {
    // pins: the inclusive limit also holds through a link
    const db = freshDatabase()
    const target = targetWith((p) => writeFileSync(p, workbookOfExactSize(ceilingBytes())))

    const directory = sourceLinkedTo(target)

    expect((await read(db, directory)).status).toBe('no-baseline')
    expect(listSnapshots(db, resolve(directory))).toHaveLength(1)
  })

  it('maps a broken link to the existing file_missing error', async () => {
    // pins: a dangling link is file_missing, never a raw ENOENT
    const db = freshDatabase()
    const directory = sourceLinkedTo(join(freshDirectory(), 'does-not-exist.csv'))

    await expect(read(db, directory)).rejects.toThrow(
      expect.objectContaining({ code: 'file_missing' }),
    )
    await expect(read(db, directory)).rejects.toThrow(WorkbookDeltaError)
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('maps a link whose target is removed after the first read to file_missing and keeps snapshots', async () => {
    // pins: a vanished target is file_missing and does not disturb stored snapshots
    const target = targetWith((p) => writeFileSync(p, CONTENT))
    const directory = sourceLinkedTo(target)
    const db = freshDatabase()
    await read(db, directory)
    rmSync(target)

    const run = () => read(db, directory, T0 + 25 * HOUR_MS)
    await expect(run()).rejects.toThrow(WorkbookDeltaError)
    await expect(run()).rejects.toThrow(expect.objectContaining({ code: 'file_missing' }))
    expect(listSnapshots(db, resolve(directory))).toHaveLength(1)
  })
})

describe('a briefing read parses each stored snapshot at most once and the delta is unchanged', () => {
  const csv = (...lines: string[]): string => `${[HEADER, ...lines].join('\n')}\n`
  const line = (id: string, amount: number): string => `${id},text ${id},${amount},${TS}`
  const row = (id: string, amount: number) => ({
    id,
    text: `text ${id}`,
    amountCents: String(amount),
    updatedAt: TS,
  })

  /** A fresh DB plus a baseline (T0) and three newer snapshots; none is pruned (none is 24h old). */
  const seeded = async (seed = true) => {
    const db = freshDatabase()
    const directory = freshDirectory()
    const write = (content: string): void => writeFileSync(join(directory, 'workbook.csv'), content)
    const at = (now: number) => read(db, directory, now)
    const storedTexts = (): string[] =>
      (db.sqlite.prepare('SELECT rows FROM workbook_snapshots').all() as { rows: string }[]).map(
        (entry) => entry.rows,
      )
    if (seed) {
      write(csv(line('a', 1), line('b', 2), line('c', 3)))
      await at(T0)
      write(csv(line('a', 1), line('b', 2), line('c', 3), line('d', 4)))
      await at(T0 + 2 * HOUR_MS)
      write(csv(line('a', 10), line('b', 2), line('d', 4)))
      await at(T0 + 3 * HOUR_MS)
      write(csv(line('a', 10), line('b', 2), line('d', 4), line('e', 5)))
      await at(T0 + 4 * HOUR_MS)
    }
    return { db, directory, write, at, storedTexts }
  }

  /** Runs `run` with `JSON.parse` spied; returns how often each stored snapshot text was parsed. */
  const snapshotParses = async (
    ctx: Awaited<ReturnType<typeof seeded>>,
    run: () => unknown,
  ): Promise<Map<string, number>> => {
    const before = new Set(ctx.storedTexts())
    const counts = new Map<string, number>()
    const original = JSON.parse
    const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (typeof text === 'string') counts.set(text, (counts.get(text) ?? 0) + 1)
      return original(text, reviver)
    })
    try {
      await run()
    } finally {
      spy.mockRestore()
    }
    const known = new Set([...before, ...ctx.storedTexts()]) // stored now, or pruned by this read
    return new Map([...counts].filter(([text]) => known.has(text)))
  }

  it('parses each of a baseline and three newer snapshots at most once', async () => {
    // pins: the read does not re-list snapshots per helper (was 3-4 parses each)
    const ctx = await seeded()
    ctx.write(csv(line('a', 10), line('b', 22), line('e', 5), line('f', 6)))

    const counts = await snapshotParses(ctx, () => ctx.at(T0 + 25 * HOUR_MS))

    expect(counts.size).toBeGreaterThan(0) // the spy really observed the snapshot parses
    expect(Math.max(...counts.values())).toBe(1)
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(4)
  })

  it('parses at most once when the workbook is unchanged (nothing new is stored)', async () => {
    // pins: the no-save path also threads the already-parsed list
    const ctx = await seeded()
    ctx.write(csv(line('a', 10), line('b', 2), line('d', 4), line('e', 5))) // = newest snapshot

    const counts = await snapshotParses(ctx, () => ctx.at(T0 + 25 * HOUR_MS))

    expect(ctx.storedTexts()).toHaveLength(4)
    expect(counts.size).toBeGreaterThan(0)
    expect(Math.max(...counts.values())).toBe(1)
  })

  it('parses at most once per snapshot when older snapshots are pruned by the same read', async () => {
    // pins: pruning reuses the parsed list instead of listing again
    const ctx = await seeded()
    ctx.write(csv(line('z', 9)))

    // now - 24h = T0 + 76h: the baseline becomes the T0 + 4h snapshot and the three older ones go.
    const counts = await snapshotParses(ctx, () => ctx.at(T0 + 100 * HOUR_MS))

    expect(listSnapshots(ctx.db, resolve(ctx.directory)).map((s) => s.capturedAt)).toEqual([
      T0 + 4 * HOUR_MS,
      T0 + 100 * HOUR_MS,
    ])
    expect(Math.max(...counts.values())).toBe(1)
  })

  it('parses at most once on the very first read (only the snapshot it just stored can be parsed)', async () => {
    // pins: the first read does not re-parse what it just stored
    const ctx = await seeded(false)
    ctx.write(csv(line('a', 1)))

    const counts = await snapshotParses(ctx, () => ctx.at(T0))

    expect([...counts.values()].every((n) => n <= 1)).toBe(true)
  })

  it('diffs against the state 24h ago and stores the new snapshot', async () => {
    // pins: baseline = newest snapshot <= now - 24h (T0); the three newer ones do not affect the diff
    const ctx = await seeded()
    ctx.write(csv(line('a', 10), line('b', 22), line('e', 5), line('f', 6)))

    expect(await ctx.at(T0 + 25 * HOUR_MS)).toEqual({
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
    expect(listSnapshots(ctx.db, resolve(ctx.directory)).map((s) => s.capturedAt)).toEqual([
      T0,
      T0 + 2 * HOUR_MS,
      T0 + 3 * HOUR_MS,
      T0 + 4 * HOUR_MS,
      T0 + 25 * HOUR_MS,
    ])
    expect(listSnapshots(ctx.db, resolve(ctx.directory))[4]?.rows).toEqual([
      row('a', 10),
      row('b', 22),
      row('e', 5),
      row('f', 6),
    ])
  })

  it('returns the same delta for an unchanged workbook and stores no snapshot', async () => {
    // pins: an unchanged workbook yields the same delta and no new snapshot row
    const ctx = await seeded()
    ctx.write(csv(line('a', 10), line('b', 2), line('d', 4), line('e', 5)))

    expect(await ctx.at(T0 + 25 * HOUR_MS)).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: true,
      delta: {
        added: [row('d', 4), row('e', 5)],
        removed: [row('c', 3)],
        changed: [{ before: row('a', 1), after: row('a', 10) }],
      },
    })
    expect(listSnapshots(ctx.db, resolve(ctx.directory))).toHaveLength(4)
  })

  it('selects the newest eligible baseline and prunes older ones, as before', async () => {
    // pins: baseline selection and pruning are unchanged by the threading
    const ctx = await seeded()
    ctx.write(csv(line('z', 9)))

    expect(await ctx.at(T0 + 100 * HOUR_MS)).toEqual({
      status: 'ok',
      baselineCapturedAt: T0 + 4 * HOUR_MS,
      // 96 hours old: beyond the tolerance, so the 24h window is not claimed.
      windowCovered: false,
      delta: {
        added: [row('z', 9)],
        removed: [row('a', 10), row('b', 2), row('d', 4), row('e', 5)],
        changed: [],
      },
    })
  })
})
