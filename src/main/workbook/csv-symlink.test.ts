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
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import {
  MAX_WORKBOOK_CSV_BYTES,
  readWorkbookDelta,
  WorkbookDeltaError,
} from './workbook-delta-service'

/*
 * Stated behaviour (issue #112, criterion 4), pinned here:
 *  - A symlinked `workbook.csv` is FOLLOWED: a link to a normal file reads exactly like the file.
 *  - The byte ceiling applies to the link TARGET (it is `stat`, not `lstat`), so a link cannot be
 *    used to bypass it: a link to an over-ceiling file rejects with `file_too_large`.
 *  - A broken link maps to the existing `file_missing` error; it never crashes or leaks ENOENT.
 *
 * Symbols that do not exist yet: `MAX_WORKBOOK_CSV_BYTES` (named import from the service, as in
 * csv-read-ceiling.test.ts) and the `file_too_large` code string. Symlinks need no privileges on
 * macOS/Linux CI; the suite is skipped where they cannot be created (Windows without developer mode).
 */

const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HEADER = 'id,text,amount_cents,updated_at'
const CONTENT = `${HEADER}\na,one,100,2026-03-01T00:00:00Z\nb,"two, 2",-5,2026-03-01T01:00:00Z\n`

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-symlink-db-'))
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) handle.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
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

const ceilingBytes = (): number => {
  if (typeof MAX_WORKBOOK_CSV_BYTES !== 'number') {
    throw new Error('workbook-delta-service must export a numeric MAX_WORKBOOK_CSV_BYTES')
  }
  return MAX_WORKBOOK_CSV_BYTES
}

/** A data folder whose `workbook.csv` is a symlink to `target` (created elsewhere). */
const sourceLinkedTo = (target: string): string => {
  const directory = freshDirectory('nexuus-symlink-source-')
  symlinkSync(target, join(directory, 'workbook.csv'))
  return directory
}

const errorOf = async (run: () => unknown): Promise<WorkbookDeltaError> => {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    return error as WorkbookDeltaError
  }
  throw new Error('expected a WorkbookDeltaError')
}

describe.skipIf(!canSymlink)('a symlinked workbook.csv', () => {
  it('is followed when it points at a normal file', async () => {
    const targetDirectory = freshDirectory('nexuus-symlink-target-')
    const target = join(targetDirectory, 'real.csv')
    writeFileSync(target, CONTENT)
    const db = freshDatabase()

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: sourceLinkedTo(target),
      now: T0,
    })

    expect(result.status).toBe('no-baseline')
    expect(listSnapshots(db)).toEqual([
      {
        capturedAt: T0,
        rows: [
          { id: 'a', text: 'one', amountCents: '100', updatedAt: '2026-03-01T00:00:00Z' },
          { id: 'b', text: 'two, 2', amountCents: '-5', updatedAt: '2026-03-01T01:00:00Z' },
        ],
      },
    ])
  })

  it('reads the target afresh each time (edits to the target show up in the delta)', async () => {
    const targetDirectory = freshDirectory('nexuus-symlink-target-')
    const target = join(targetDirectory, 'real.csv')
    writeFileSync(target, CONTENT)
    const directory = sourceLinkedTo(target)
    const db = freshDatabase()
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeFileSync(target, `${CONTENT}c,three,7,2026-03-02T00:00:00Z\n`)

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 25 * 3_600_000,
    })

    expect(result.delta.added.map((row) => row.id)).toEqual(['c'])
  })

  it('is followed when the data folder itself is a symlink', async () => {
    const realFolder = freshDirectory('nexuus-symlink-realfolder-')
    writeFileSync(join(realFolder, 'workbook.csv'), CONTENT)
    const linkParent = freshDirectory('nexuus-symlink-linkparent-')
    const link = join(linkParent, 'data')
    symlinkSync(realFolder, link, 'dir')
    const db = freshDatabase()

    const result = await readWorkbookDelta({ db, dataSourcePath: link, now: T0 })

    expect(result.status).toBe('no-baseline')
    expect(listSnapshots(db)[0]?.rows).toHaveLength(2)
  })

  it('applies the byte ceiling to the target: a link to an over-ceiling file is rejected', async () => {
    const targetDirectory = freshDirectory('nexuus-symlink-big-')
    const target = join(targetDirectory, 'huge.csv')
    const fd = openSync(target, 'w')
    try {
      ftruncateSync(fd, ceilingBytes() + 1) // sparse: no disk use
    } finally {
      closeSync(fd)
    }
    const db = freshDatabase()

    const error = await errorOf(() =>
      readWorkbookDelta({ db, dataSourcePath: sourceLinkedTo(target), now: T0 }),
    )

    // lstat would report the link's own tiny size and let this through; stat must be used.
    expect(error.code).toBe('file_too_large')
    expect(listSnapshots(db)).toEqual([])
  })

  it('still reads a link whose target is exactly at the ceiling', async () => {
    const targetDirectory = freshDirectory('nexuus-symlink-exact-')
    const target = join(targetDirectory, 'exact.csv')
    const prefix = `${HEADER}\na,`
    const suffix = ',1,2026-03-01T00:00:00Z\n'
    writeFileSync(
      target,
      `${prefix}${'x'.repeat(ceilingBytes() - prefix.length - suffix.length)}${suffix}`,
    )
    const db = freshDatabase()

    const result = await readWorkbookDelta({ db, dataSourcePath: sourceLinkedTo(target), now: T0 })

    expect(result.status).toBe('no-baseline')
    expect(listSnapshots(db)).toHaveLength(1)
  })

  it('maps a broken link to the existing file_missing error', async () => {
    const targetDirectory = freshDirectory('nexuus-symlink-gone-')
    const db = freshDatabase()

    const error = await errorOf(() =>
      readWorkbookDelta({
        db,
        dataSourcePath: sourceLinkedTo(join(targetDirectory, 'does-not-exist.csv')),
        now: T0,
      }),
    )

    expect(error.code).toBe('file_missing')
    expect(listSnapshots(db)).toEqual([])
  })

  it('maps a link whose target is removed after the first read to file_missing and keeps snapshots', async () => {
    const targetDirectory = freshDirectory('nexuus-symlink-vanish-')
    const target = join(targetDirectory, 'real.csv')
    writeFileSync(target, CONTENT)
    const directory = sourceLinkedTo(target)
    const db = freshDatabase()
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    rmSync(target)

    const error = await errorOf(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 25 * 3_600_000 }),
    )

    expect(error.code).toBe('file_missing')
    expect(listSnapshots(db)).toHaveLength(1)
  })
})
