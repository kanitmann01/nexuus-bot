// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { setCalendarPath } from '../calendar/calendar-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'
import { setSetting } from '../database/settings-repository'
import { xlsxOf } from '../workbook/__fixtures__/xlsx-builder'
import { readWorkbookDelta } from '../workbook/workbook-delta-service'
import { gatherAskContext, MAX_ASK_CONTEXT_ENTRY_BYTES } from './ask-context'

const T0 = Date.UTC(2026, 3, 1, 9)
const FALLBACK = 'Source name unavailable'
const EMPTY = { text: '', sources: [] }
const dirs: string[] = []
const dbs: DatabaseHandle[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-context-'))
  dirs.push(dir)
  const db = openDatabase(dir)
  dbs.push(db)
  return { db, dir }
}
const row = (id: string, text: string, amountCents = '1') => ({
  id,
  text,
  amountCents,
  updatedAt: '2026-03-01T00:00:00Z',
})
const OLD = Date.now() - 2 * 86_400_000
const seedWorkbook = (
  db: DatabaseHandle,
  dir: string,
  before: ReturnType<typeof row>[],
  after = before,
) => {
  db.orm
    .insert(workbookSnapshots)
    .values({ sourcePath: resolve(dir), capturedAt: OLD, rows: JSON.stringify(before) })
    .run()
  const csv = after.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)
  writeFileSync(join(dir, 'workbook.csv'), `id,text,amount_cents,updated_at\n${csv.join('\n')}\n`)
}
const writeWorkbook = (dir: string, rows: ReturnType<typeof row>[]) => {
  const csv = rows.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)
  writeFileSync(join(dir, 'workbook.csv'), `id,text,amount_cents,updated_at\n${csv.join('\n')}\n`)
}
const item = (id: string, title: string, at: number, read = false, body = 'b') => ({
  id,
  title,
  body,
  source: 'agent',
  receivedAt: new Date(at),
  read,
})
const seedInbox = (db: DatabaseHandle, items: ReturnType<typeof item>[]) => {
  db.orm.insert(inboxItems).values(items).run()
}

it('names the xlsx file when that is the workbook present', async () => {
  const { db, dir } = setup()
  db.orm
    .insert(workbookSnapshots)
    .values({
      sourcePath: resolve(dir),
      capturedAt: OLD,
      rows: JSON.stringify([row('x', 'before')]),
    })
    .run()
  writeFileSync(
    join(dir, 'workbook.xlsx'),
    xlsxOf([
      {
        name: 'Sheet1',
        rows: [
          ['id', 'text', 'amount_cents', 'updated_at'],
          ['x', 'after', '2', '2026-03-01T00:00:00Z'],
        ],
      },
    ]),
  )

  const context = await gatherAskContext({ database: db, dataSourcePath: dir })

  expect(context.sources).toEqual([{ name: 'workbook.xlsx' }])
})

it('caps, orders, dedupes and names both readers safely', async () => {
  const { db, dir } = setup()
  const before = Array.from({ length: 60 }, (_, i) => row(`r${i + 1}`, 'before', '1250'))
  seedWorkbook(
    db,
    dir,
    before,
    before.map((r) => row(r.id, 'changed', '1250')),
  )
  const specials: [string, string][] = [
    ['dup-a', 'Renewal'],
    ['dup-b', 'Renewal'],
    ['blank-id', '  \t '],
    ['path-id', 'notes/plan'],
    ['key-id', 'inbox:abc'],
  ]
  seedInbox(db, [
    ...Array.from({ length: 20 }, (_, i) => item(`n${i}`, `Item ${i}`, T0 + i)),
    ...specials.map(([id, title], i) => item(id, title, T0 + 20 + i)),
    item('read', 'Already read', T0 + 1000, true),
  ])
  const context = await gatherAskContext({ database: db, dataSourcePath: dir })
  const names = context.sources.map((source) => source.name)
  expect(context.text.match(/r\d+/g)).toHaveLength(50)
  expect(context.text).toContain('$12.50')
  expect(context.text).not.toContain('1250')
  expect(names.slice(0, 6)).toEqual([
    'workbook.csv',
    'inbox:abc',
    'notes/plan',
    FALLBACK,
    'Renewal',
    'Renewal',
  ])
  expect([names.length, names[20]]).toEqual([21, 'Item 5'])
  expect(names.some((name) => name.includes(dir) || name.includes(db.sqlite.name))).toBe(false)
  for (const id of ['dup-a', 'blank-id', 'path-id', 'key-id']) expect(names).not.toContain(id)
})

// Restored from the locked RED suite: every read failure contributes nothing, and the caps count
// what the reader consumes (changed rows / unread items), not the raw CSV rows or the newest rows.
type Fixture = () => { db: DatabaseHandle; dir: string }
it.each<[string, Fixture, (context: { text: string; sources: { name: string }[] }) => void]>([
  [
    'workbook: no baseline contributes nothing',
    () => {
      const s = setup()
      writeWorkbook(s.dir, [row('r1', 'Alpha')])
      return s
    },
    (context) => expect(context).toEqual(EMPTY),
  ],
  [
    'workbook: invalid CSV contributes nothing',
    () => {
      const s = setup()
      seedWorkbook(s.db, s.dir, [row('r1', 'before')])
      writeFileSync(join(s.dir, 'workbook.csv'), 'id,text\na,b\n')
      return s
    },
    (context) => expect(context).toEqual(EMPTY),
  ],
  [
    'workbook: a thrown delta error contributes nothing',
    () => {
      const s = setup()
      seedWorkbook(s.db, s.dir, [row('r1', 'before')])
      rmSync(join(s.dir, 'workbook.csv'))
      return s
    },
    (context) => expect(context).toEqual(EMPTY),
  ],
  [
    'workbook: a missing file contributes nothing',
    () => setup(),
    (context) => expect(context).toEqual(EMPTY),
  ],
  [
    'inbox: no inputs at all is the empty context',
    () => setup(),
    (context) => expect(context).toEqual(EMPTY),
  ],
  [
    'workbook: an ok but unchanged workbook is not a consumed source',
    () => {
      const s = setup()
      const same = [row('r1', 'Alpha'), row('r2', 'Beta')]
      seedWorkbook(s.db, s.dir, same, same)
      return s
    },
    (context) => expect(context).toEqual(EMPTY),
  ],
  [
    'inbox: the cap counts unread items, so 20 newer read items hide nothing',
    () => {
      const s = setup()
      seedInbox(s.db, [
        ...Array.from({ length: 20 }, (_, i) =>
          item(`read${i}`, `Read ${i}`, T0 + 10_000 + i, true),
        ),
        ...Array.from({ length: 5 }, (_, i) => item(`unread${i}`, `Unread ${i}`, T0 + i)),
      ])
      return s
    },
    (context) => {
      expect(context.sources.map((source) => source.name)).toEqual([
        'Unread 4',
        'Unread 3',
        'Unread 2',
        'Unread 1',
        'Unread 0',
      ])
    },
  ],
  [
    'workbook: the cap counts changed rows, not CSV rows',
    () => {
      const s = setup()
      const before = Array.from({ length: 200 }, (_, i) =>
        row(`r${String(i).padStart(3, '0')}`, 'x'),
      )
      seedWorkbook(
        s.db,
        s.dir,
        before,
        before.map((r) => (r.id === 'r150' ? row('r150', 'changed far down') : r)),
      )
      return s
    },
    (context) => {
      expect(context.text).toContain('changed far down')
      // The changed row, then the one read-store pointer line (#257 adds the pointer).
      expect(context.text.split('\n')).toHaveLength(2)
      expect(context.sources).toEqual([{ name: 'workbook.csv' }])
    },
  ],
  [
    'workbook: removed rows are labelled and changed rows keep their before and after',
    () => {
      const s = setup()
      seedWorkbook(
        s.db,
        s.dir,
        [row('keep', 'same', '100'), row('edit', 'old text', '200'), row('gone', 'deleted', '300')],
        [row('keep', 'same', '100'), row('edit', 'new text', '250')],
      )
      return s
    },
    (context) => {
      expect(context.text).toContain('edit | changed | old text ($2.00) -> new text ($2.50)')
      expect(context.text).toContain('gone | removed | deleted | $3.00')
    },
  ],
  [
    'a failing workbook read contributes nothing but keeps the inbox',
    () => {
      const s = setup()
      seedInbox(s.db, [item('abc', 'Renewal', T0)])
      writeWorkbook(s.dir, [row('r1', 'x')])
      const broken = new Proxy(s.db, {
        get: (target, key) =>
          key === 'orm'
            ? new Proxy(target.orm, {
                get: (orm, method) => {
                  if (method === 'transaction')
                    return () => {
                      throw new Database.SqliteError('workbook unavailable', 'SQLITE_ERROR')
                    }
                  const value = Reflect.get(orm, method)
                  return typeof value === 'function' ? value.bind(orm) : value
                },
              })
            : Reflect.get(target, key),
      })
      return { db: broken, dir: s.dir }
    },
    (context) => expect(context.sources).toEqual([{ name: 'Renewal' }]),
  ],
  [
    'a failing inbox read contributes nothing but keeps the workbook',
    () => {
      const s = setup()
      seedWorkbook(s.db, s.dir, [row('r1', 'before')], [row('r1', 'after')])
      const broken = new Proxy(s.db, {
        get: (target, key) =>
          key === 'orm'
            ? new Proxy(target.orm, {
                get: (orm, method) => {
                  if (method === 'select')
                    return () => {
                      throw new Database.SqliteError('inbox unavailable', 'SQLITE_ERROR')
                    }
                  const value = Reflect.get(orm, method)
                  return typeof value === 'function' ? value.bind(orm) : value
                },
              })
            : Reflect.get(target, key),
      })
      return { db: broken, dir: s.dir }
    },
    (context) => expect(context.sources).toEqual([{ name: 'workbook.csv' }]),
  ],
  [
    'inbox: a padded title is named trimmed',
    () => {
      const s = setup()
      seedInbox(s.db, [item('a', '  Renewal \t', T0)])
      return s
    },
    (context) => expect(context.sources).toEqual([{ name: 'Renewal' }]),
  ],
  [
    'names never carry the data-source folder, a path from a CSV cell, or an inbox id',
    () => {
      const s = setup()
      const secret = '/Users/someone/private/payroll.xlsx'
      seedWorkbook(s.db, s.dir, [row('r1', 'before')], [row('r1', secret)])
      seedInbox(s.db, [item('abc-123', 'Renewal', T0)])
      return s
    },
    (context) => {
      const secret = '/Users/someone/private/payroll.xlsx'
      expect(context.text).toContain(secret)
      expect(context.sources).toEqual([{ name: 'workbook.csv' }, { name: 'Renewal' }])
      for (const source of context.sources) expect(source.name).not.toMatch(/[/\\]|^inbox:/)
      expect(JSON.stringify(context.sources)).not.toContain('abc-123')
    },
  ],
])('%s', async (_name, fixture, check) => {
  const { db, dir } = fixture()
  check(await gatherAskContext({ database: db, dataSourcePath: dir }))
})

it('formats money from the decimal string without losing precision', async () => {
  const { db, dir } = setup()
  seedWorkbook(db, dir, [row('r1', 'before', '0')], [row('r1', 'after', '9007199254740993')])
  const context = await gatherAskContext({ database: db, dataSourcePath: dir })
  expect(context.text).toContain('$90071992547409.93')
  // Number('9007199254740993') rounds down, so this is what a float conversion would print.
  expect(context.text).not.toContain('$90071992547409.92')
})

it('caps one entry at the byte limit and leaves one exactly at it unchanged', async () => {
  const { db, dir } = setup()
  seedInbox(db, [
    item('exact', 'Exact', T0, false, 'x'.repeat(MAX_ASK_CONTEXT_ENTRY_BYTES)),
    item('over', 'Over', T0 + 1, false, 'y'.repeat(MAX_ASK_CONTEXT_ENTRY_BYTES + 1)),
  ])
  const context = await gatherAskContext({ database: db, dataSourcePath: dir })
  const body = (title: string): string =>
    context.text
      .split('\n')
      .find((line) => line.startsWith(`${title} - `))
      ?.slice(`${title} - `.length) ?? ''
  expect(Buffer.byteLength(body('Exact'))).toBe(MAX_ASK_CONTEXT_ENTRY_BYTES)
  expect(body('Exact')).toBe('x'.repeat(MAX_ASK_CONTEXT_ENTRY_BYTES))
  expect(Buffer.byteLength(body('Over'))).toBeLessThanOrEqual(MAX_ASK_CONTEXT_ENTRY_BYTES)
  expect(body('Over').endsWith('…')).toBe(true)
})

it('caps a workbook row line as well as an inbox body', async () => {
  const { db, dir } = setup()
  seedWorkbook(
    db,
    dir,
    [row('r1', 'before')],
    [row('r1', 'z'.repeat(MAX_ASK_CONTEXT_ENTRY_BYTES + 1))],
  )
  const [line] = (await gatherAskContext({ database: db, dataSourcePath: dir })).text.split('\n')
  expect(Buffer.byteLength(line ?? '')).toBeLessThanOrEqual(MAX_ASK_CONTEXT_ENTRY_BYTES)
  expect(line?.endsWith('…')).toBe(true)
})

it('an ask does not advance the saved baseline, so a later brief still sees the delta', async () => {
  const { db, dir } = setup()
  seedWorkbook(db, dir, [row('r1', 'before', '100')], [row('r1', 'after', '100')])
  const saved = () => db.orm.select().from(workbookSnapshots).all()
  const before = saved()

  expect((await gatherAskContext({ database: db, dataSourcePath: dir })).text).toContain('after')
  expect(saved()).toEqual(before)

  const brief = await readWorkbookDelta({ db, dataSourcePath: dir, now: Date.now() })
  expect(brief.delta.changed).toHaveLength(1)
  // The desk brief path is the one that captures.
  expect(saved()).toHaveLength(before.length + 1)
})

const icsAt = (ms: number): string =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')

const writeCalendar = (dir: string, events: string[]): string => {
  const path = join(dir, 'calendar.ics')
  writeFileSync(path, ['BEGIN:VCALENDAR', ...events, 'END:VCALENDAR'].join('\r\n'))
  return path
}

describe('ask context: calendar', () => {
  it('adds upcoming events and names the calendar file as a source', async () => {
    const { db, dir } = setup()
    const start = Date.now() + 3_600_000
    setCalendarPath(
      db,
      writeCalendar(dir, [
        [
          'BEGIN:VEVENT',
          'UID:événement-日本語',
          'SUMMARY:Réunion budget 日本語',
          `DTSTART:${icsAt(start)}`,
          'LOCATION:Salle 2',
          'END:VEVENT',
        ].join('\r\n'),
      ]),
    )
    const context = await gatherAskContext({ database: db, dataSourcePath: dir })
    expect(context.text).toContain('Réunion budget 日本語 @ Salle 2')
    expect(context.sources).toEqual([{ name: 'calendar.ics' }])
  })

  it('a missing calendar file contributes nothing', async () => {
    const { db, dir } = setup()
    setCalendarPath(db, join(dir, 'gone.ics'))
    expect(await gatherAskContext({ database: db, dataSourcePath: dir })).toEqual(EMPTY)
  })

  it('an unreadable calendar contributes nothing', async () => {
    const { db, dir } = setup()
    setCalendarPath(db, writeCalendar(dir, ['not an event']))
    expect(await gatherAskContext({ database: db, dataSourcePath: dir })).toEqual(EMPTY)
  })

  it('no calendar path contributes nothing', async () => {
    const { db, dir } = setup()
    expect(await gatherAskContext({ database: db, dataSourcePath: dir })).toEqual(EMPTY)
  })
})

it('keeps reserved synthetic Inbox remnants out of fresh Ask without deleting real notes', async () => {
  const { db, dir } = setup()
  seedInbox(db, [
    item('sample-inbox-renewal', 'LEGACY-SAMPLE-REMNANT', T0),
    item(
      'mail-thread:Sample mail: Northwind renewal timing',
      'ALTERED-SAMPLE-MAIL',
      T0,
      false,
      'changed body',
    ),
    item('personal', 'PERSONAL-ASK-FIXTURE', T0),
  ])
  const context = await gatherAskContext({ database: db, dataSourcePath: dir })
  expect(context.text).not.toContain('LEGACY-SAMPLE-REMNANT')
  expect(context.text).not.toContain('ALTERED-SAMPLE-MAIL')
  expect(context.text).toContain('PERSONAL-ASK-FIXTURE')
})

it('flags sample data first only while the source is the sample', async () => {
  const { db, dir } = setup()
  setSetting(db, 'sample_data', '1')
  setSetting(db, 'sample_source_path', resolve(dir))
  seedInbox(db, [item('s1', 'Sample renewal', T0)])

  const context = await gatherAskContext({ database: db, dataSourcePath: dir })
  expect(context.text.split('\n')[0]).toMatch(/^SAMPLE DATA:/)
  expect(context.text).toContain('Sample renewal')

  setSetting(db, 'sample_source_path', resolve(dir, 'other'))
  const real = await gatherAskContext({ database: db, dataSourcePath: dir })
  expect(real.text).not.toContain('SAMPLE DATA:')
})

it('points at read-store once when there are highlights, and keeps the context empty otherwise', async () => {
  // pins: a pointer that changes the empty-context contract, or repeats per source
  const { db, dir } = setup()
  expect((await gatherAskContext({ database: db, dataSourcePath: dir })).text).toBe('')
  seedInbox(db, [item('a', 'Renewal', T0)])
  const context = await gatherAskContext({ database: db, dataSourcePath: dir })
  const pointer = 'These are highlights; call read-store to read more from any store.'
  expect(context.text.split('\n').filter((line) => line.includes('read-store'))).toEqual([pointer])
  expect(context.text.split('\n').at(-1)).toBe(pointer)
  expect(context.sources).toEqual([{ name: 'Renewal' }])
})

it('formats added and removed workbook rows', async () => {
  const { db, dir } = setup()
  seedWorkbook(db, dir, [row('gone', 'removed row', '300')], [row('new', 'added row', '250')])

  const context = await gatherAskContext({ database: db, dataSourcePath: dir })

  expect(context.text).toContain('new | added row | $2.50')
  expect(context.text).toContain('gone | removed | removed row | $3.00')
})
