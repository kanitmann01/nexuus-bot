// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as calendar from '../calendar/calendar-file'
import { setCalendarPath } from '../calendar/calendar-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'
import { setSetting } from '../database/settings-repository'
import { markHandled } from '../mail/mail-store'
import { setSettingEntry } from '../settings/settings-store'
import * as workbook from '../workbook/workbook-delta-service'
import { composeWorkView, MAX_WORK_ITEMS } from './work-view'

const NOW = Date.UTC(2026, 3, 1, 9)
const OLD = NOW - 3_600_000
const dirs: string[] = []
const dbs: DatabaseHandle[] = []

afterEach(() => {
  vi.restoreAllMocks()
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
  it('carries the sample flag only while the desk reads the sample folder', async () => {
    const { db, dir } = setup()
    const plain = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(plain.sample).toBe(false)

    setSetting(db, 'sample_data', '1')
    setSetting(db, 'sample_source_path', resolve(dir))
    const sampled = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(sampled.sample).toBe(true)

    // The flag alone never labels another folder as sample.
    const other = await composeWorkView({
      database: db,
      dataSourcePath: join(dir, 'elsewhere'),
      now: NOW,
    })
    expect(other.sample).toBe(false)
  })

  it.each([false, true])(
    'drops completed workbook rows while waiting for calendar (resumed: %s)',
    async (resume) => {
      const { db, dir } = setup()
      seedWorkbook(
        db,
        dir,
        [row('r1', 'before')],
        [row('r1', 'private-change', '110', '2026-03-02T00:00:00Z')],
      )
      seedMail(db, [{ id: 'm', title: 'Independent mail', at: NOW }])
      setCalendarPath(db, calendarFile(dir, []))
      const read = vi.spyOn(workbook, 'readWorkbookDelta')
      vi.spyOn(calendar, 'readCalendarEvents').mockImplementationOnce(async () => {
        // The workbook reader has finished. Its own epoch check already passed.
        const result = await read.mock.results[0]?.value
        expect(result?.delta.changed).toHaveLength(1)
        setSettingEntry(db, 'workbook_paused', true)
        if (resume) setSettingEntry(db, 'workbook_paused', false)
        return []
      })

      const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
      expect(view.sources[0]).toMatchObject({ status: resume ? 'unavailable' : 'paused', count: 0 })
      expect(view.items.map((item) => item.title)).toEqual(['Independent mail'])
      expect(JSON.stringify(view)).not.toContain('private-change')
    },
  )

  it('shows every unavailable source instead of hiding it', async () => {
    const { db, dir } = setup()
    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })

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

  it('pools workbook changes, unread mail and upcoming calendar events', async () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('r1', 'before')],
      [row('r1', 'after', '250', '2026-03-02T00:00:00Z')],
    )
    seedMail(db, [{ id: 'm1', title: 'Renewal', at: NOW - 1000 }])
    setCalendarPath(db, calendarFile(dir, [event('c1', 'Budget review', '20260401T120000Z')]))

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => [source.id, source.status, source.count])).toEqual([
      ['workbook', 'ready', 1],
      ['calendar', 'ready', 1],
      ['mail', 'ready', 1],
    ])
    // Closest to now first: a fresh message, then tomorrow's event, then an old row.
    expect(view.items.map((item) => item.source)).toEqual(['mail', 'calendar', 'workbook'])
    expect(view.items.find((item) => item.source === 'calendar')).toMatchObject({
      title: 'Budget review',
    })
    expect(view.note).toBe('3 things waiting across 3 sources.')
  })

  it('lets each source fail independently: a broken workbook hides nothing else', async () => {
    const { db, dir } = setup()
    seedWorkbook(db, dir, [row('r1', 'before')])
    writeFileSync(join(dir, 'workbook.csv'), 'id,text\na,b\n')
    seedMail(db, [{ id: 'm1', title: 'Still here', at: NOW }])
    setCalendarPath(db, calendarFile(dir, [event('c1', 'Still here too', '20260401T120000Z')]))

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => source.status)).toEqual(['unavailable', 'ready', 'ready'])
    expect(view.items.map((item) => item.source).sort()).toEqual(['calendar', 'mail'])
  })

  it('keeps a connected calendar with a missing file visible as unavailable', async () => {
    const { db, dir } = setup()
    setCalendarPath(db, join(dir, 'gone.ics'))
    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.find((source) => source.id === 'calendar')).toMatchObject({
      status: 'unavailable',
      note: 'The calendar file was not found.',
    })
  })

  it('is quiet, not unavailable, when a source is connected but has nothing', async () => {
    const { db, dir } = setup()
    seedWorkbook(db, dir, [row('r1', 'same')], [row('r1', 'same')])
    setCalendarPath(db, calendarFile(dir, []))
    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => source.status)).toEqual(['quiet', 'quiet', 'quiet'])
    expect(view.note).toBe('Nothing is waiting.')
    expect(view.sources.find((source) => source.id === 'calendar')?.note).toBe(
      'Nothing on calendar.ics in the next 7 days.',
    )
  })

  it('pools added and removed workbook rows, not only changed ones', async () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('keep', 'same'), row('gone', 'old')],
      [row('keep', 'same'), row('new', 'fresh')],
    )
    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })

    expect(view.sources.find((source) => source.id === 'workbook')?.count).toBe(2)
    expect(view.items.map((item) => item.key).sort()).toEqual([
      'workbook:added:new',
      'workbook:removed:gone',
    ])
  })

  it('keeps every digit of a large amount instead of rounding it', async () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('r1', 'big', '1')],
      [row('r1', 'big', '900719925474099300', '2026-03-02T00:00:00Z')],
    )
    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.items[0]?.detail).toBe('Changed · $0.01 → $9007199254740993.00')
  })

  it('keeps unicode titles and caps the pooled list', async () => {
    const { db, dir } = setup()
    seedMail(
      db,
      Array.from({ length: 15 }, (_, index) => ({
        id: `m${index}`,
        title: `日本語 ${index} 👍`,
        at: NOW - index,
      })),
    )
    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.find((source) => source.id === 'mail')?.count).toBe(15)
    expect(view.items).toHaveLength(10)
    expect(view.items.length).toBeLessThanOrEqual(MAX_WORK_ITEMS)
    expect(view.items[0]?.title).toBe('日本語 0 👍')
    expect(view.items.filter((item) => item.source === 'mail')).toHaveLength(10)
  })

  it('sets a handled thread aside using the mail store, by source or by id', async () => {
    const { db, dir } = setup()
    markHandled(db, 'thread-a', () => 10)
    markHandled(db, 'm3', () => 11)
    seedMail(db, [
      { id: 'm1', title: 'Handled by source', at: NOW, source: 'thread-a' },
      { id: 'm2', title: 'Still open', at: NOW - 1 },
      { id: 'm3', title: 'Handled by id', at: NOW - 2 },
    ])

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    const mail = view.sources.find((source) => source.id === 'mail')
    expect(mail?.count).toBe(1)
    expect(mail?.note).toBe('1 unread message. 2 handled threads set aside.')
    expect(view.items.filter((item) => item.source === 'mail').map((item) => item.title)).toEqual([
      'Still open',
    ])
  })

  it('puts the soonest upcoming event first, not the furthest', async () => {
    const { db, dir } = setup()
    const at = (ms: number): string =>
      new Date(ms)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z')
    setCalendarPath(
      db,
      calendarFile(dir, [
        event('far', 'Far away', at(NOW + 6 * 86_400_000)),
        event('soon', 'In ten minutes', at(NOW + 10 * 60_000)),
      ]),
    )

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(
      view.items.filter((item) => item.source === 'calendar').map((item) => item.title),
    ).toEqual(['In ten minutes', 'Far away'])
  })

  it("sorts before cutting, so a source's newest row is not dropped", async () => {
    const { db, dir } = setup()
    const ids = Array.from({ length: 11 }, (_, index) => `r${String(index).padStart(2, '0')}`)
    seedWorkbook(
      db,
      dir,
      ids.map((id) => row(id, 'before')),
      ids.map((id, index) =>
        row(id, 'after', '1', new Date(Date.UTC(2026, 2, 1, 0, index)).toISOString()),
      ),
    )

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    const keys = view.items.map((item) => item.key)
    expect(view.items).toHaveLength(10)
    // r10 is the newest but last in CSV order: a pre-sort cut would have dropped it.
    expect(keys).toContain('workbook:changed:r10')
    expect(keys).not.toContain('workbook:changed:r00')
  })
  it('lets the calendar fail alone: the workbook and mail stay readable', async () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('r1', 'before')],
      [row('r1', 'after', '250', '2026-03-02T00:00:00Z')],
    )
    seedMail(db, [{ id: 'm1', title: 'Still here', at: NOW }])
    setCalendarPath(db, join(dir, 'gone.ics'))

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => source.status)).toEqual(['ready', 'unavailable', 'ready'])
    expect(view.items.map((item) => item.source).sort()).toEqual(['mail', 'workbook'])
    expect(view.sources.find((source) => source.id === 'calendar')?.note).toBe(
      'The calendar file was not found.',
    )
  })

  it('lets mail fail alone: a broken inbox table hides nothing else', async () => {
    const { db, dir } = setup()
    seedWorkbook(
      db,
      dir,
      [row('r1', 'before')],
      [row('r1', 'after', '250', '2026-03-02T00:00:00Z')],
    )
    setCalendarPath(db, calendarFile(dir, [event('c1', 'Budget review', '20260401T120000Z')]))
    // Corrupt only the mail store's source table, as a damaged profile could.
    db.sqlite.exec('DROP TABLE inbox_items')

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.sources.map((source) => source.status)).toEqual(['ready', 'ready', 'unavailable'])
    expect(view.items.map((item) => item.source).sort()).toEqual(['calendar', 'workbook'])
    expect(view.sources.find((source) => source.id === 'mail')?.note).toBe(
      'Mail could not be read.',
    )
  })

  it('keeps an unexpected source failure to that source, and logs it', async () => {
    const { db, dir } = setup()
    seedMail(db, [{ id: 'm1', title: 'Still here', at: NOW }])
    setCalendarPath(db, calendarFile(dir, [event('c1', 'Budget review', '20260401T120000Z')]))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    // A NUL byte in the path makes the workbook reader throw a plain TypeError.
    const view = await composeWorkView({
      database: db,
      dataSourcePath: `${dir}\0`,
      now: NOW,
    })

    expect(view.sources.map((source) => source.status)).toEqual(['unavailable', 'ready', 'ready'])
    expect(view.items.map((item) => item.source).sort()).toEqual(['calendar', 'mail'])
    expect(view.sources.find((source) => source.id === 'workbook')?.note).toBe(
      'The workbook could not be read.',
    )
    expect(logged).toHaveBeenCalledWith(
      '[work-view] workbook could not be read (TypeError ERR_INVALID_ARG_VALUE)',
    )
  })

  it('ranks an ongoing event by its end, not by how long ago it started', async () => {
    const { db, dir } = setup()
    const at = (ms: number): string =>
      new Date(ms)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z')
    const fiveHoursAgo = NOW - 5 * 3_600_000
    setCalendarPath(
      db,
      calendarFile(dir, [
        event('ongoing', 'Ongoing', at(fiveHoursAgo), at(NOW + 30 * 60_000)),
        event('later', 'Later today', at(NOW + 2 * 3_600_000)),
      ]),
    )

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    expect(view.items.map((item) => item.title)).toEqual(['Ongoing', 'Later today'])
  })
})

describe('composeWorkView: mapped workbook rows', () => {
  const cell = (display: string) => ({ display, canonical: display })
  const mappedRow = (amount: string) => ({
    deal: cell('Acme'),
    region: cell('EU'),
    stage: cell('Open'),
    amount: cell(amount),
    close: cell('2026-03-03'),
  })

  it('shows a mapped changed deal with its display amount and close date', async () => {
    const { db, dir } = setup()
    const { setWorkbookMapping } = await import('../workbook/workbook-mapping')
    setWorkbookMapping(db, dir, {
      filePath: join(dir, 'sales.csv'),
      sheet: null,
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    })
    db.orm
      .insert(workbookSnapshots)
      .values({
        sourcePath: resolve(dir),
        capturedAt: OLD,
        rows: JSON.stringify([mappedRow('12000')]),
      })
      .run()
    writeFileSync(
      join(dir, 'sales.csv'),
      'Deal,Region,Stage,Amount,Close date\nAcme,EU,Negotiation,15500,2026-03-03\n',
    )

    const view = await composeWorkView({ database: db, dataSourcePath: dir, now: NOW })
    const item = view.items.find((entry) => entry.source === 'workbook')
    expect(item?.title).toBe('Acme · Negotiation')
    expect(item?.detail).toContain('12000 → 15500')
    expect(item?.at).toBe(Date.parse('2026-03-03'))
  })
})
