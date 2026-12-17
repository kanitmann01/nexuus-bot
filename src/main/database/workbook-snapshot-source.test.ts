// @vitest-environment node
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { isMappedDeltaResult, type WorkbookRow } from '../../shared/workbook'
import {
  MAX_WORKBOOK_CSV_BYTES,
  readWorkbookDelta,
  type WorkbookDeltaError,
} from '../workbook/workbook-delta-service'
import { DATABASE_FILE_NAME, type DatabaseHandle, openDatabase } from './database'
import journal from './migrations/meta/_journal.json'
import { workbookSnapshots } from './schema'
import {
  listSnapshots,
  pruneSnapshots,
  saveSnapshotIfChanged,
} from './workbook-snapshot-repository'

/*
 * #104: snapshots are keyed by data source (`path.resolve(dataSourcePath)`). Every repository
 * function takes the source explicitly; `selectBaseline` stays pure. Each table row names the
 * regression it pins in the comment above it.
 */

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 2, 10, 12, 0, 0)
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations')
const HEADER = 'id,text,amount_cents,updated_at\n'

const dirs: string[] = []
const handles: DatabaseHandle[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-source-key-'))
  dirs.push(dir)
  return dir
}
const freshDb = (dir = temp()): DatabaseHandle => {
  const handle = openDatabase(dir)
  handles.push(handle)
  return handle
}
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const rowsFor = (tag: string): WorkbookRow[] => [
  { id: 'a', text: tag, amountCents: '100', updatedAt: '2026-03-01T09:00:00Z' },
]
/** Writes `<dir>/workbook.csv` with one row `<id>,<text>` and returns the folder. */
const put = (dir: string, id = 'a', text = 'one'): string => {
  writeFileSync(join(dir, 'workbook.csv'), `${HEADER}${id},${text},1,2026-03-01T00:00:00Z\n`)
  return dir
}
const SRC = { A: '/data/a', B: '/data/b' } as const

describe('repository: per-source snapshots', () => {
  // Ops are "<folder><capturedAt>=<tag>"; flags are T/F per save; state lists every stored row.
  it.each<[string, string, string, string]>([
    // PK was captured_at alone: B's same-millisecond insert was silently dropped.
    ['same-ms, two folders', 'A1000=x B1000=y', 'TT', 'A1000=x B1000=y'],
    // Interleaving must neither mix histories nor reorder within a source.
    ['interleaved', 'A1000=a B1500=b B2500=c A2000=d', 'TTTT', 'A1000=a A2000=d B1500=b B2500=c'],
    // Change detection compared with the newest snapshot of ANY folder, skipping B's first capture.
    ['same rows, other folder', 'A1000=s B2000=s A3000=s', 'TTF', 'A1000=s B2000=s'],
    // Existing contract inside one source: the first write wins on a duplicate capturedAt.
    ['same-ms duplicate, one folder', 'A1000=x A1000=y', 'TF', 'A1000=x'],
  ])('%s', (_name, ops, flags, state) => {
    const db = freshDb()
    const saved = ops.split(' ').map((op) => {
      const [at = '', tag = ''] = op.slice(1).split('=')
      const which = op[0] as 'A' | 'B'
      return saveSnapshotIfChanged(db, Number(at), rowsFor(tag), SRC[which]) ? 'T' : 'F'
    })
    const stored = (['A', 'B'] as const).flatMap((w) =>
      listSnapshots(db, SRC[w]).map(
        (s) => `${w}${s.capturedAt}=${(s.rows as WorkbookRow[])[0]?.text}`,
      ),
    )
    expect(saved.join('')).toBe(flags)
    expect(stored.join(' ')).toBe(state)
    expect(listSnapshots(db, '/data/never')).toEqual([])
  })

  // Hours before NOW per folder; the prune target; how many it deleted; what is left per folder.
  const ago = (hours: number[]): number[] => hours.map((n) => NOW - n * HOUR)
  it.each<[string, number[], number[], 'A' | 'B', number, number[], number[]]>([
    // A global `captured_at < baseline` delete wiped B's older (240h) baseline when pruning A.
    ['prune A, B older baseline', [120, 72, 1], [240, 48, 1], 'A', 1, [72, 1], [240, 48, 1]],
    // The baseline came from B's list, so A's lone 500h-old snapshot was deleted.
    ['prune B, A sole snapshot', [500], [72, 1], 'B', 0, [500], [72, 1]],
    // The sole-snapshot guard must be per source, not "the table has more than one row".
    ['prune B, A sole + B old', [500], [100, 50, 1], 'B', 1, [500], [50, 1]],
    // Inside one source the rule (keep baseline + newer) is unchanged.
    ['own source unchanged', [72, 48, 25, 10], [5], 'A', 2, [25, 10], [5]],
  ])('%s', (_name, aHours, bHours, target, deleted, aLeft, bLeft) => {
    const db = freshDb()
    for (const [which, hours] of [
      ['A', aHours],
      ['B', bHours],
    ] as const)
      for (const at of ago(hours))
        saveSnapshotIfChanged(db, at, rowsFor(`${which}-${at}`), SRC[which])
    expect(pruneSnapshots(db, NOW, SRC[target])).toBe(deleted)
    const left = (source: string): number[] => listSnapshots(db, source).map((s) => s.capturedAt)
    expect([left(SRC.A), left(SRC.B)]).toEqual([ago(aLeft), ago(bLeft)])
  })
})

describe('readWorkbookDelta: switching folders', () => {
  /** "<status>@<baseline hours after T0>[+covered|-uncovered] <+added -removed ~changed>". */
  const summary = (r: Awaited<ReturnType<typeof readWorkbookDelta>>): string => {
    if (isMappedDeltaResult(r)) return 'mapped'
    const baseline = r.baselineCapturedAt === null ? null : (r.baselineCapturedAt - T0) / HOUR
    const delta = [
      ...r.delta.added.map((x) => `+${x.id}`),
      ...r.delta.removed.map((x) => `-${x.id}`),
      ...r.delta.changed.map((x) => `~${x.after.id}`),
    ]
    return `${r.status}@${baseline}${r.windowCovered ? '+' : '-'} ${delta.join(' ')}`.trim()
  }
  const NB = 'no-baseline@null-'

  // Steps are "<folder>@<hours after T0> v<n>"; each rewrites that folder's row text to v<n>.
  it.each<[string, string[], string[]]>([
    // Folder switch diffed A's baseline against B's rows: "-a1 +b1" on screen.
    ['switch: new folder', ['A@0 v1', 'B@1 v1'], [NB, NB]],
    // Switching back took B's snapshot (global newest <= 24h) as A's baseline.
    ['switch back resumes window', ['A@0 v1', 'B@1 v1', 'A@25 v2'], [NB, NB, 'ok@0+ ~a1']],
    // Window coverage is per source: A's baseline is only 2h old, so uncovered but still A's own.
    ['switch back inside 24h', ['A@0 v1', 'B@1 v1', 'A@2 v2'], [NB, NB, 'ok@0- ~a1']],
    // Interleaved reads must each diff only their own history.
    [
      'interleaved reads',
      ['A@0 v1', 'B@2 v1', 'A@26 v2', 'B@27 v2'],
      [NB, NB, 'ok@0- ~a1', 'ok@2+ ~b1'],
    ],
    // PK collision dropped B's snapshot, so B's next read was no-baseline.
    [
      'same-ms reads',
      ['A@0 v1', 'B@0 v1', 'A@25 v2', 'B@25 v2'],
      [NB, NB, 'ok@0+ ~a1', 'ok@0+ ~b1'],
    ],
    // A's captures at 30h/60h pruned B's only (older) snapshot, so B fell back to no-baseline.
    [
      'prune A keeps B baseline',
      ['A@0 v1', 'B@1 v1', 'A@30 v2', 'A@60 v3', 'B@61 v1'],
      [NB, NB, 'ok@0- ~a1', 'ok@30- ~a1', 'ok@1-'],
    ],
  ])('%s', async (_name, steps, expected) => {
    const db = freshDb()
    const folders = { A: temp(), B: temp() }
    const actual: string[] = []
    for (const step of steps) {
      const [at = '', version = ''] = step.split(' ')
      const [which, hours] = at.split('@') as ['A' | 'B', string]
      put(folders[which], `${which.toLowerCase()}1`, `${which}-${version}`)
      actual.push(
        summary(
          await readWorkbookDelta({
            db,
            dataSourcePath: folders[which],
            now: T0 + Number(hours) * HOUR,
          }),
        ),
      )
    }
    expect(actual).toEqual(expected)
  })

  // Identity is path.resolve(): realpath would throw for a folder the user is still choosing.
  const link = (dir: string, scratch: string): string => {
    symlinkSync(dir, join(scratch, 'link'))
    return join(scratch, 'link')
  }
  it.each<[string, (dir: string, scratch: string) => string, string]>([
    ['absolute path', (dir) => dir, 'ok'],
    ['trailing slash', (dir) => `${dir}/`, 'ok'],
    ['dot segments', (dir) => `${dir}/sub/..`, 'ok'],
    // resolve() anchors a relative path at cwd, so it is the SAME source (ticket wording differs).
    ['relative path', (dir) => relative(process.cwd(), dir), 'ok'],
    // Documented choice: a symlink to the same folder is a different source.
    ['symlinked path', link, 'no-baseline'],
  ])('source identity: %s', async (_name, variant, status) => {
    const db = freshDb()
    const dir = put(temp())
    await readWorkbookDelta({ db, dataSourcePath: dir, now: T0 })
    const second = await readWorkbookDelta({
      db,
      dataSourcePath: variant(dir, temp()),
      now: T0 + HOUR,
    })
    expect(second.status).toBe(status)
    const keys = db.orm
      .select()
      .from(workbookSnapshots)
      .all()
      .map((r) => r.sourcePath)
    expect(keys).toContain(resolve(dir))
    expect(keys.every((key) => key === resolve(key))).toBe(true) // never the raw argument
  })

  const bad = (dir: string): string => {
    writeFileSync(join(dir, 'workbook.csv'), 'id,text\na,b\n')
    return dir
  }
  const tooLarge = (dir: string): string => {
    const file = join(put(dir), 'workbook.csv')
    truncateSync(file, MAX_WORKBOOK_CSV_BYTES + 1)
    return dir
  }
  // Errors are unchanged and write nothing for the failing source or any other.
  it.each<[string, (dir: string) => string | null]>([
    ['no_data_source', () => null], // must throw before path.resolve(null) would TypeError
    ['file_missing', (dir) => dir],
    ['invalid_csv', (dir) => bad(dir)],
    ['file_too_large', tooLarge],
  ])('error %s leaves every source untouched', async (code, prepare) => {
    const db = freshDb()
    const other = put(temp())
    await readWorkbookDelta({ db, dataSourcePath: other, now: T0 })
    const failing = prepare(temp())
    let caught: WorkbookDeltaError | undefined
    try {
      await readWorkbookDelta({ db, dataSourcePath: failing, now: T0 + 50 * HOUR })
    } catch (error) {
      caught = error as WorkbookDeltaError
    }
    expect(caught?.code).toBe(code)
    if (failing !== null) expect(listSnapshots(db, resolve(failing))).toEqual([])
    expect(listSnapshots(db, resolve(other)).map((s) => s.capturedAt)).toEqual([T0])
  })
})

describe('migration 0004 and upgrade from 0003', () => {
  /** A database exactly as 0003 left it: migrations 0000-0003 applied, plus legacy snapshots. */
  const buildLegacyDb = (dir: string, legacyRows: number): void => {
    const sqlite = new Database(join(dir, DATABASE_FILE_NAME))
    sqlite.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
    )
    for (const entry of journal.entries.filter((e) => e.idx <= 3)) {
      const sql = readFileSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8')
      for (const statement of sql.split('--> statement-breakpoint'))
        if (statement.trim()) sqlite.exec(statement)
      sqlite
        .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
        .run(createHash('sha256').update(sql).digest('hex'), entry.when)
    }
    for (let i = 0; i < legacyRows; i++)
      sqlite
        .prepare('INSERT INTO workbook_snapshots (captured_at, rows) VALUES (?, ?)')
        .run(T0 - (i + 1) * 24 * HOUR, JSON.stringify(rowsFor(`legacy-${i}`)))
    sqlite.close()
  }

  // Legacy rows have unknown provenance; keeping them under any folder fabricates a baseline.
  // (0 rows: a `when` older than 0003's would also make runMigrations skip 0004 silently.)
  it.each([2, 0])(
    'upgrading a 0003 database with %i rows discards them and works',
    async (legacyRows) => {
      const dir = temp()
      buildLegacyDb(dir, legacyRows)
      const db = freshDb(dir)
      const source = put(temp())

      expect(db.sqlite.prepare('SELECT source_path FROM workbook_snapshots').all()).toEqual([])
      expect((await readWorkbookDelta({ db, dataSourcePath: source, now: T0 })).status).toBe(
        'no-baseline',
      )
      put(source, 'a', 'two')
      expect(
        await readWorkbookDelta({ db, dataSourcePath: source, now: T0 + 25 * HOUR }),
      ).toMatchObject({
        status: 'ok',
        baselineCapturedAt: T0,
        windowCovered: true,
      })
    },
  )

  it('has a (source_path, captured_at) key, indexed ordered reads, and a documented discard', () => {
    const db = freshDb()
    const columns = db.sqlite.pragma('table_info(workbook_snapshots)') as {
      name: string
      notnull: number
      pk: number
    }[]
    const key = columns.filter((c) => c.pk > 0).toSorted((a, b) => a.pk - b.pk)
    expect(key.map((c) => c.name)).toEqual(['source_path', 'captured_at'])
    expect(columns.find((c) => c.name === 'source_path')?.notnull).toBe(1)

    const plan = db.sqlite
      .prepare(
        'EXPLAIN QUERY PLAN SELECT captured_at, rows FROM workbook_snapshots WHERE source_path = ? ORDER BY captured_at',
      )
      .all('/x') as { detail: string }[]
    expect(plan.map((p) => p.detail).join(' ')).not.toMatch(/SCAN|TEMP B-TREE/)

    const file = readdirSync(MIGRATIONS_DIR).find((f) => /^0004_.*\.sql$/.test(f))
    expect(readFileSync(join(MIGRATIONS_DIR, file ?? 'missing'), 'utf8')).toMatch(/^--.*discard/im)
    expect(readdirSync(join(MIGRATIONS_DIR, 'meta'))).toContain('0004_snapshot.json')
    // #39 added 0005 (model_calls), #41 added 0007 (action_receipts), #43 added
    // 0006 (memories), #50 added 0008 (calendar), #51 added 0009 (mail) and
    // #47 added 0010 (feedback and belief evidence), #220 added 0011
    // (the local onboarding log), #256 added 0012 (ledger text and flags) and
    // #272 added 0013 (activity events), #278 added 0014 (inbox cards),
    // #289 added 0015 (the daily digest) and 0016 adds the local profile.
    expect(journal.entries).toHaveLength(17)
  })
})
