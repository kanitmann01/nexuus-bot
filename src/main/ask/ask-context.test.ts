// @vitest-environment node
// RED tests for #40 (issue comment "Scope decision: #40 must consume context"; spec-40-interfaces.md
// "What a source is"). Fake provider seam: none needed here - the gatherer is pure and sync.
//
// ASSUMED (the scope decision pins behaviour, not these names; flagged in the hand-off report):
//   ./ask-context                gatherAskContext({ database, dataSourcePath }) ->
//                                { text: string, sources: { name: string }[] }, synchronously
//   `database` is the app DatabaseHandle (inbox + workbook snapshots) and `dataSourcePath` is the
//   configured data-source folder; the workbook text is at most 50 changed rows as `id | text |
//   amount` lines, the inbox at most 20 unread items as `title - body`, newest first.
// The module does not exist yet, so every row fails at module resolution.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'

interface AskContext {
  text: string
  sources: { name: string }[]
}

const DAY_MS = 86_400_000
const HEADER = 'id,text,amount_cents,updated_at'
const FALLBACK = 'Source name unavailable'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-ask-context-db-'))
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) handle.close()
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

const row = (
  id: string,
  text: string,
  amountCents: string,
  updatedAt = '2026-03-01T00:00:00Z',
): WorkbookRow => ({ id, text, amountCents, updatedAt })

const writeWorkbook = (directory: string, rows: WorkbookRow[]): void =>
  writeFileSync(
    join(directory, 'workbook.csv'),
    `${[HEADER, ...rows.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)].join('\n')}\n`,
  )

/** A baseline older than the 24 h window keeps `readWorkbookDelta` at status 'ok'. */
const seedBaseline = (database: DatabaseHandle, directory: string, rows: WorkbookRow[]): void => {
  database.orm
    .insert(workbookSnapshots)
    .values({
      sourcePath: resolve(directory),
      capturedAt: Date.now() - 2 * DAY_MS,
      rows: JSON.stringify(rows),
    })
    .run()
}

const inboxItem = (
  id: string,
  title: string,
  body: string,
  receivedAt: number,
  read = false,
): typeof inboxItems.$inferInsert => ({
  id,
  title,
  body,
  source: 'agent',
  receivedAt: new Date(receivedAt),
  read,
})

const seedInbox = (database: DatabaseHandle, items: (typeof inboxItems.$inferInsert)[]): void => {
  database.orm.insert(inboxItems).values(items).run()
}

interface Fixture {
  /** Writes `<dataSourcePath>/workbook.csv`. */
  files?: ((directory: string) => void) | undefined
  /** Seeds a workbook snapshot before the gather. */
  baseline?: ((database: DatabaseHandle, directory: string) => void) | undefined
  /** Seeds inbox rows before the gather. */
  inbox?: ((database: DatabaseHandle) => void) | undefined
}

type Check = (context: AskContext, directory: string) => void

const gather = async (database: DatabaseHandle, dataSourcePath: string): Promise<AskContext> => {
  const module = (await import(/* @vite-ignore */ './ask-context')) as {
    gatherAskContext: (input: { database: DatabaseHandle; dataSourcePath: string }) => AskContext
  }
  return module.gatherAskContext({ database, dataSourcePath })
}

const run = async (
  fixture: Fixture,
): Promise<{ context: AskContext; directory: string; database: DatabaseHandle }> => {
  const database = freshDatabase()
  const directory = freshDirectory('nexuus-ask-context-source-')
  fixture.baseline?.(database, directory)
  fixture.files?.(directory)
  fixture.inbox?.(database)
  return { context: await gather(database, directory), directory, database }
}

const names = (context: AskContext): string[] => context.sources.map((source) => source.name)

const manyRows = (text: (i: number) => string): WorkbookRow[] =>
  Array.from({ length: 60 }, (_, index) =>
    row(`r${String(index + 1).padStart(3, '0')}`, text(index + 1), '1'),
  )

const before = [
  row('r1', 'Alpha before', '1250'),
  row('r2', 'Beta before', '300'),
  row('r3', 'Gamma before', '7'),
]
const after = [
  row('r1', 'Alpha after', '1250'),
  row('r2', 'Beta after', '340'),
  row('r3', 'Gamma after', '7'),
]

describe('gatherAskContext: workbook', () => {
  it.each<[string, Fixture, Check]>([
    [
      // pins: a real delta reaches the prompt, named once as workbook.csv (never a path)
      'ok delta contributes its changed rows and one workbook source',
      {
        baseline: (db, dir) => seedBaseline(db, dir, before),
        files: (dir) => writeWorkbook(dir, after),
      },
      (context, directory) => {
        for (const entry of after) expect(context.text).toContain(entry.id)
        expect(context.text).toContain('Alpha after')
        expect(context.text).toContain('Gamma after')
        expect(context.text).toMatch(/12[.,]?50/)
        // three changed rows, one source: dedupe by identity
        expect(context.sources).toEqual([{ name: 'workbook.csv' }])
        expect(context.text).not.toContain(directory)
        expect(context.text).not.toContain(resolve(directory))
      },
    ],
    [
      // pins: the first read of a folder is a baseline, not consumed material
      'no baseline contributes nothing',
      { files: (dir) => writeWorkbook(dir, after) },
      (context) => {
        expect(context).toEqual({ text: '', sources: [] })
      },
    ],
    [
      // pins: a failed read is not a consumed source
      'invalid CSV contributes nothing',
      {
        baseline: (db, dir) => seedBaseline(db, dir, before),
        files: (dir) => writeFileSync(join(dir, 'workbook.csv'), 'id,text\na,b\n'),
      },
      (context) => {
        expect(context).toEqual({ text: '', sources: [] })
      },
    ],
    [
      // pins: a thrown WorkbookDeltaError is swallowed, not surfaced as a source
      'a thrown WorkbookDeltaError contributes nothing',
      { baseline: (db, dir) => seedBaseline(db, dir, before) },
      (context) => {
        expect(context).toEqual({ text: '', sources: [] })
      },
    ],
    [
      // pins: a missing folder/file is an empty read, not an error answer
      'a missing workbook file contributes nothing',
      {},
      (context) => {
        expect(context).toEqual({ text: '', sources: [] })
      },
    ],
    [
      // pins: the workbook block stays bounded at 50 changed rows
      '60 changed rows are capped at 50',
      {
        baseline: (db, dir) => {
          seedBaseline(
            db,
            dir,
            manyRows((i) => `before ${i}`),
          )
        },
        files: (dir) =>
          writeWorkbook(
            dir,
            manyRows((i) => `after ${i}`),
          ),
      },
      (context) => {
        const included = context.text.match(/r\d{3}/g) ?? []
        expect(included).toHaveLength(50)
        expect(context.text).toContain('r001')
        expect(context.text).toContain('r050')
        expect(context.text).not.toMatch(/r05[1-9]|r060/)
        expect(context.sources).toEqual([{ name: 'workbook.csv' }])
      },
    ],
  ])('%s', async (_name, fixture, check) => {
    const { context, directory } = await run(fixture)
    check(context, directory)
  })
})

describe('gatherAskContext: inbox', () => {
  const T0 = Date.UTC(2026, 3, 1, 9, 0, 0)

  it.each<[string, Fixture, Check]>([
    [
      // pins: unread-only, newest first, capped at 20
      '25 unread items are capped at 20, newest first',
      {
        inbox: (db) =>
          seedInbox(
            db,
            Array.from({ length: 25 }, (_, i) =>
              inboxItem(
                `i${String(i + 1).padStart(2, '0')}`,
                `Item ${String(i + 1).padStart(2, '0')}`,
                'body',
                T0 + i * 1000,
              ),
            ),
          ),
      },
      (context) => {
        expect(context.sources).toHaveLength(20)
        expect(names(context)[0]).toBe('Item 25')
        expect(names(context)[19]).toBe('Item 06')
        expect(context.text).not.toContain('Item 05')
        expect(context.text.indexOf('Item 25')).toBeLessThan(context.text.indexOf('Item 06'))
      },
    ],
    [
      // pins: read items are not context
      'read items are excluded',
      {
        inbox: (db) =>
          seedInbox(db, [
            inboxItem('read', 'Already read', 'nothing to do', T0 + 2000, true),
            inboxItem('unread', 'Still unread', 'needs a look', T0 + 1000),
          ]),
      },
      (context) => {
        expect(names(context)).toEqual(['Still unread'])
        expect(context.text).not.toContain('Already read')
      },
    ],
    [
      // pins: a blank label never leaks an id or a path; the entry still exists once
      'a whitespace-only title becomes the exact fallback, listed once',
      {
        inbox: (db) => seedInbox(db, [inboxItem('blank', '  \t ', 'body text', T0)]),
      },
      (context) => {
        expect(context.sources).toEqual([{ name: FALLBACK }])
      },
    ],
    [
      // pins: distinct identities with equal labels stay two entries
      'two items with the same title are two entries',
      {
        inbox: (db) =>
          seedInbox(db, [
            inboxItem('a', 'Renewal', 'first', T0 + 1000),
            inboxItem('b', 'Renewal', 'second', T0),
          ]),
      },
      (context) => {
        expect(context.sources).toEqual([{ name: 'Renewal' }, { name: 'Renewal' }])
      },
    ],
    [
      // pins: nothing read -> empty context, not a placeholder source
      'no inputs at all is the empty context',
      {},
      (context) => {
        expect(context).toEqual({ text: '', sources: [] })
      },
    ],
  ])('%s', async (_name, fixture, check) => {
    const { context, directory } = await run(fixture)
    check(context, directory)
  })
})

describe('gatherAskContext: ordering and no leaked paths', () => {
  it('workbook sources come before inbox sources, each group in its own order', async () => {
    // pins: first-consumption order is workbook then inbox newest-first
    const { context } = await run({
      baseline: (db, dir) => seedBaseline(db, dir, before),
      files: (dir) => writeWorkbook(dir, after),
      inbox: (db) =>
        seedInbox(db, [
          inboxItem('older', 'Older note', 'body', Date.UTC(2026, 3, 1, 8, 0, 0)),
          inboxItem('newer', 'Newer note', 'body', Date.UTC(2026, 3, 1, 9, 0, 0)),
        ]),
    })

    expect(names(context)).toEqual(['workbook.csv', 'Newer note', 'Older note'])
    expect(context.text).toContain('Alpha after')
    expect(context.text.indexOf('Alpha after')).toBeLessThan(context.text.indexOf('Newer note'))
  })

  it('no source name is a path, and skip-a-title never falls back to an id', async () => {
    // pins: display names only - no separator, no absolute data-source or database path
    const { context, directory, database } = await run({
      baseline: (db, dir) => seedBaseline(db, dir, before),
      files: (dir) => writeWorkbook(dir, after),
      inbox: (db) =>
        seedInbox(db, [
          inboxItem('blank-title', '   ', 'body', Date.UTC(2026, 3, 1, 9, 0, 0)),
          inboxItem('named', 'Renewal', 'body', Date.UTC(2026, 3, 1, 8, 0, 0)),
        ]),
    })
    const dbFile = database.sqlite.name

    expect(names(context)).toEqual(['workbook.csv', FALLBACK, 'Renewal'])
    for (const name of names(context)) {
      expect(name).not.toMatch(/[/\\]/)
      expect(name).not.toContain(directory)
      expect(name).not.toContain(resolve(directory))
      expect(name).not.toContain(dbFile)
      expect(name).not.toMatch(/^inbox:/)
      expect(name).not.toBe('blank-title')
    }
  })
})
