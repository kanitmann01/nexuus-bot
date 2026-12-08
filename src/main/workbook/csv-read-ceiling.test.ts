// @vitest-environment node
import { closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { briefSchema } from '../../shared/brief'
import { composeBrief } from '../brief/compose-brief'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { handleWorkbookDelta } from '../ipc'
import { WorkbookParseError } from './csv-workbook'
import {
  MAX_WORKBOOK_CSV_BYTES,
  readWorkbookDelta,
  WorkbookDeltaError,
} from './workbook-delta-service'

/*
 * Contract pinned by this file (issue #112, criterion 1; D45):
 *  - `MAX_WORKBOOK_CSV_BYTES` is exported from `./workbook-delta-service` and is the ONE ceiling
 *    shared by the implementation and these tests. A file of exactly that many bytes reads
 *    normally; one byte more is rejected BEFORE it is read or parsed.
 *  - The rejection is a `WorkbookDeltaError` with code `file_too_large` (a new member of
 *    `WorkbookDeltaErrorCode`). It is not a `WorkbookParseError` and not `invalid_csv`.
 *  - `readWorkbookDelta` is awaited here, so it may be async (see csv-read-async.test.ts).
 *  - Nothing is written to the snapshot table and nothing is pruned on rejection.
 *  - Downstream surfaces keep their EXISTING shapes (no renderer change): the brief reports
 *    `{ status: 'invalid', expectedPath }` and `workbook:delta` reports `WORKBOOK_INVALID`.
 *
 * Symbols that do not exist yet: `MAX_WORKBOOK_CSV_BYTES` (named import, so this file also fails
 * type-checking until the builder adds it) and the `file_too_large` code string.
 */

const HEADER = 'id,text,amount_cents,updated_at'
const TS = '2026-03-01T00:00:00Z'
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HOUR_MS = 3_600_000
const MB = 1024 * 1024

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-ceiling-db-'))
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) handle.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** The shared ceiling, with a clear failure if the builder has not exported it yet. */
const ceilingBytes = (): number => {
  if (typeof MAX_WORKBOOK_CSV_BYTES !== 'number') {
    throw new Error('workbook-delta-service must export a numeric MAX_WORKBOOK_CSV_BYTES')
  }
  return MAX_WORKBOOK_CSV_BYTES
}

/** A valid one-row workbook whose size is exactly `bytes` (ASCII padding in the text field). */
const workbookOfExactSize = (bytes: number): string => {
  const prefix = `${HEADER}\na,`
  const suffix = `,1,${TS}\n`
  const padding = bytes - prefix.length - suffix.length
  if (padding < 0) throw new Error('size too small for a workbook')
  const content = `${prefix}${'x'.repeat(padding)}${suffix}`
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

const sourceWithContent = (content: string): string => {
  const directory = freshDirectory('nexuus-ceiling-source-')
  writeFileSync(join(directory, 'workbook.csv'), content)
  return directory
}

const sourceWithSparse = (bytes: number): string => {
  const directory = freshDirectory('nexuus-ceiling-sparse-')
  writeSparseFile(join(directory, 'workbook.csv'), bytes)
  return directory
}

const failureOf = async (run: () => unknown): Promise<unknown> => {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('expected the read to reject')
}

describe('the workbook CSV byte ceiling', () => {
  it('is a documented, exported constant of a sensible size', () => {
    const ceiling = ceilingBytes()

    expect(Number.isSafeInteger(ceiling)).toBe(true)
    // Large enough for a 50k-row workbook (~3 MB), small enough to stop a hundreds-of-MB file.
    expect(ceiling).toBeGreaterThanOrEqual(4 * MB)
    expect(ceiling).toBeLessThanOrEqual(100 * MB)
  })

  it('reads a file of exactly the ceiling normally', async () => {
    const db = freshDatabase()
    const directory = sourceWithContent(workbookOfExactSize(ceilingBytes()))

    const result = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    expect(result).toEqual({
      status: 'no-baseline',
      baselineCapturedAt: null,
      windowCovered: false,
      delta: { added: [], removed: [], changed: [] },
    })
    expect(listSnapshots(db)).toHaveLength(1)
    expect(listSnapshots(db)[0]?.rows[0]?.id).toBe('a')
  })

  it('rejects a file one byte over the ceiling with a typed error', async () => {
    const db = freshDatabase()
    // Valid CSV content, so only the size can be the reason for rejection.
    const directory = sourceWithContent(workbookOfExactSize(ceilingBytes() + 1))

    const error = await failureOf(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }),
    )

    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as WorkbookDeltaError).code).toBe('file_too_large')
    expect(listSnapshots(db)).toEqual([])
  })

  it('distinguishes the ceiling error from every parse and missing-file failure', async () => {
    const db = freshDatabase()
    const directory = sourceWithContent(workbookOfExactSize(ceilingBytes() + 1))

    const error = await failureOf(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }),
    )

    expect(error).not.toBeInstanceOf(WorkbookParseError)
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    for (const other of ['invalid_csv', 'file_missing', 'no_data_source']) {
      expect((error as WorkbookDeltaError).code).not.toBe(other)
    }
  })

  it('rejects an over-size file even when its content is not valid CSV (size wins)', async () => {
    const db = freshDatabase()
    const directory = sourceWithSparse(ceilingBytes() + 1)

    const error = await failureOf(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }),
    )

    expect((error as WorkbookDeltaError).code).toBe('file_too_large')
  })

  it('rejects a 200 MB file quickly, without parsing or buffering it', async () => {
    const db = freshDatabase()
    const directory = sourceWithSparse(200 * MB)

    const started = performance.now()
    const error = await failureOf(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }),
    )
    const elapsedMs = performance.now() - started

    expect((error as WorkbookDeltaError).code).toBe('file_too_large')
    // A stat-before-read rejection takes ~1 ms; a full read and parse of 200 MB takes seconds.
    expect(elapsedMs).toBeLessThan(1000)
    expect(listSnapshots(db)).toEqual([])
  })

  it('keeps existing snapshots untouched when a later read is over the ceiling', async () => {
    const db = freshDatabase()
    const directory = sourceWithContent(`${HEADER}\na,one,1,${TS}\n`)
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    const before = listSnapshots(db)
    writeFileSync(join(directory, 'workbook.csv'), workbookOfExactSize(ceilingBytes() + 1))

    const error = await failureOf(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 100 * HOUR_MS }),
    )

    expect((error as WorkbookDeltaError).code).toBe('file_too_large')
    expect(listSnapshots(db)).toEqual(before)
  })
})

describe('the ceiling error downstream (existing surfaces keep their shape)', () => {
  const tooLarge = async (): Promise<WorkbookDeltaError> => {
    const directory = sourceWithSparse(ceilingBytes() + 1)
    return (await failureOf(() =>
      readWorkbookDelta({ db: freshDatabase(), dataSourcePath: directory, now: T0 }),
    )) as WorkbookDeltaError
  }

  it('composeBrief reports the existing invalid status, which still satisfies the brief schema', async () => {
    const error = await tooLarge()

    const brief = composeBrief({
      workbook: { ok: false, code: error.code },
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
    const error = await tooLarge()
    const appFileUrl = pathToFileURL('/app/out/renderer/index.html').toString()

    const response = await handleWorkbookDelta({
      senderUrl: appFileUrl,
      payload: {},
      navigationTargets: { appFileUrl, devServerUrl: undefined },
      readWorkbookDelta: () => {
        throw error
      },
    })

    expect(response).toEqual({
      ok: false,
      error: { code: 'WORKBOOK_INVALID', message: expect.any(String) },
    })
  })
})
