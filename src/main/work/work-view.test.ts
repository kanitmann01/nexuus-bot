// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setCalendarPath } from '../calendar/calendar-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'
import { markHandled } from '../mail/mail-store'
import { composeWorkView, MAX_WORK_ITEMS } from './work-view'

const NOW = Date.UTC(2026, 3, 1, 9)
const OLD = NOW - 3_600_000
const dirs: string[] = []
const dbs: DatabaseHandle[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const setup = (): { db: DatabaseHandle; dir: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-work-view-'))
  dirs.push(dir)
  const db = openDatabase(dir)
  dbs.push(db)
  return { db, dir }
}

const row = (id: string, text: string, amountCents = '1', updatedAt = '2026-03-01T00:00:00Z') => ({
  id,
  text,
  amountCents,
  updatedAt,
})

const seedWorkbook = (
  db: DatabaseHandle,
  dir: string,
  before: ReturnType<typeof row>[],
  after = before,
): void => {
  db.orm
    .insert(workbookSnapshots)
    .values({ sourcePath: resolve(dir), capturedAt: OLD, rows: JSON.stringify(before) })
    .run()
  const csv = after.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)
  writeFileSync(join(dir, 'workbook.csv'), `id,text,amount_cents,updated_at\n${csv.join('\n')}\n`)
}

const seedMail = (
  db: DatabaseHandle,
  items: {
    id: string
    title: string
    at: number
    read?: boolean
    body?: string
    source?: string
  }[],
): void => {
  db.orm
    .insert(inboxItems)
    .values(
      items.map((item) => ({
        id: item.id,
        title: item.title,
        body: item.body ?? 'body',
        source: item.source ?? 'agent',
        receivedAt: new Date(item.at),
        read: item.read ?? false,
      })),
    )
    .run()
}

const calendarFile = (dir: string, events: string[]): string => {
  const path = join(dir, 'calendar.ics')
  writeFileSync(path, ['BEGIN:VCALENDAR', ...events, 'END:VCALENDAR'].join('\r\n'))
  return path
}

const event = (uid: string, summary: string, start: string, end?: string): string =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    `DTSTART:${start}`,
    ...(end ? [`DTEND:${end}`] : []),
    'END:VEVENT',
  ].join('\r\n')

describe('composeWorkView: one view of three sources', () => {
  it('shows every unavailable source instead of hiding it', () => {
    const { db, dir } = setup()
    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })

    expect(view.sources.map((source) => [source.id, source.status])).toEqual([
      ['workbook', 'unavailable'],
      ['calendar', 'unavailable'],
      ['mail', 'quiet'],
    ])
    expect(view.note).toBe(
      'Nothing is waiting. The workbook and the calendar are not available, so this is partial.',
    )
    expect(view.sources.find((source) => source.id === 'mail')?.note).toBe('No unread messages.')
    expect(view.items).toEqual([])
  })

  it('pools workbook changes, unread mail and upcoming calendar events', () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('r1', 'before')],
      [row('r1', 'after', '250', '2026-03-02T00:00:00Z')],
    )
    seedMail(db, [{ id: 'm1', title: 'Renewal', at: NOW - 1000 }])
    setCalendarPath(db, calendarFile(dir, [event('c1', 'Budget review', '20260401T120000Z')]))

    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => [source.id, source.status, source.count])).toEqual([
      ['workbook', 'ready', 1],
      ['calendar', 'ready', 1],
      ['mail', 'ready', 1],
    ])
    expect(view.items.map((item) => item.source).sort()).toEqual(['calendar', 'mail', 'workbook'])
    expect(view.items[0]).toMatchObject({ source: 'calendar', title: 'Budget review' })
    expect(view.note).toBe('3 things waiting across 3 sources.')
  })

  it('lets each source fail independently: a broken workbook hides nothing else', () => {
    const { db, dir } = setup()
    seedWorkbook(db, dir, [row('r1', 'before')])
    writeFileSync(join(dir, 'workbook.csv'), 'id,text\na,b\n')
    seedMail(db, [{ id: 'm1', title: 'Still here', at: NOW }])
    setCalendarPath(db, calendarFile(dir, [event('c1', 'Still here too', '20260401T120000Z')]))

    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => source.status)).toEqual(['unavailable', 'ready', 'ready'])
    expect(view.items.map((item) => item.source).sort()).toEqual(['calendar', 'mail'])
  })

  it('keeps a connected calendar with a missing file visible as unavailable', () => {
    const { db, dir } = setup()
    setCalendarPath(db, join(dir, 'gone.ics'))
    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.find((source) => source.id === 'calendar')).toMatchObject({
      status: 'unavailable',
      note: 'The calendar file was not found.',
    })
  })

  it('is quiet, not unavailable, when a source is connected but has nothing', () => {
    const { db, dir } = setup()
    seedWorkbook(db, dir, [row('r1', 'same')], [row('r1', 'same')])
    setCalendarPath(db, calendarFile(dir, []))
    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => source.status)).toEqual(['quiet', 'quiet', 'quiet'])
    expect(view.note).toBe('Nothing is waiting.')
    expect(view.sources.find((source) => source.id === 'calendar')?.note).toBe(
      'Nothing on calendar.ics in the next 7 days.',
    )
  })

  it('keeps every digit of a large amount instead of rounding it', () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('r1', 'big', '1')],
      [row('r1', 'big', '900719925474099300', '2026-03-02T00:00:00Z')],
    )
    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.items[0]?.detail).toBe('Changed · $0.01 → $9007199254740993.00')
  })

  it('keeps unicode titles and caps the pooled list', () => {
    const { db, dir } = setup()
    seedMail(
      db,
      Array.from({ length: 15 }, (_, index) => ({
        id: `m${index}`,
        title: `日本語 ${index} 👍`,
        at: NOW - index,
      })),
    )
    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.find((source) => source.id === 'mail')?.count).toBe(15)
    expect(view.items).toHaveLength(10)
    expect(view.items.length).toBeLessThanOrEqual(MAX_WORK_ITEMS)
    expect(view.items[0]?.title).toBe('日本語 0 👍')
    expect(view.items.filter((item) => item.source === 'mail')).toHaveLength(10)
  })

  it('sets a handled thread aside using the mail store, by source or by id', () => {
    const { db, dir } = setup()
    markHandled(db, 'thread-a', () => 10)
    markHandled(db, 'm3', () => 11)
    seedMail(db, [
      { id: 'm1', title: 'Handled by source', at: NOW, source: 'thread-a' },
      { id: 'm2', title: 'Still open', at: NOW - 1 },
      { id: 'm3', title: 'Handled by id', at: NOW - 2 },
    ])

    const view = composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    const mail = view.sources.find((source) => source.id === 'mail')
    expect(mail?.count).toBe(1)
    expect(mail?.note).toBe('1 unread message. 2 handled threads set aside.')
    expect(view.items.filter((item) => item.source === 'mail').map((item) => item.title)).toEqual([
      'Still open',
    ])
  })
})
