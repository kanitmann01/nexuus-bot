// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { CalendarFileError } from './calendar-file'
import { setCalendarPath } from './calendar-store'
import { composeCalendarView } from './calendar-view'

const NOW = Date.UTC(2026, 3, 1, 8)
const dirs: string[] = []
const dbs: DatabaseHandle[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const setup = (): { db: DatabaseHandle; dir: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-calendar-view-'))
  dirs.push(dir)
  const db = openDatabase(dir)
  dbs.push(db)
  return { db, dir }
}

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:standup',
  'SUMMARY:Standup',
  'DTSTART:20260401T091500Z',
  'DTEND:20260401T094500Z',
  'LOCATION:Room 1',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:holiday',
  'SUMMARY:Holiday',
  'DTSTART;VALUE=DATE:20260402',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

describe('composeCalendarView', () => {
  it('says plainly that no calendar is connected, without an error', async () => {
    const { db } = setup()

    expect(await composeCalendarView({ database: db, now: NOW })).toEqual({
      connected: false,
      path: null,
      events: [],
    })
  })

  it('reads the connected file through the existing reader and maps only view fields', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'work.ics')
    writeFileSync(path, ICS)
    setCalendarPath(db, path)

    const view = await composeCalendarView({ database: db, now: NOW })

    expect(view.connected).toBe(true)
    expect(view.path).toBe(path)
    expect(view.events).toEqual([
      {
        uid: 'standup',
        summary: 'Standup',
        startsAt: Date.UTC(2026, 3, 1, 9, 15),
        endsAt: Date.UTC(2026, 3, 1, 9, 45),
        location: 'Room 1',
        allDay: false,
      },
      {
        uid: 'holiday',
        summary: 'Holiday',
        startsAt: new Date(2026, 3, 2).getTime(),
        endsAt: new Date(2026, 3, 3).getTime(),
        location: null,
        allDay: true,
      },
    ])
  })

  it('keeps a chosen file that cannot be read a typed calendar error', async () => {
    const { db, dir } = setup()
    setCalendarPath(db, join(dir, 'missing.ics'))

    await expect(composeCalendarView({ database: db, now: NOW })).rejects.toMatchObject({
      name: 'CalendarFileError',
      code: 'file_missing',
    })
    await expect(composeCalendarView({ database: db, now: NOW })).rejects.toBeInstanceOf(
      CalendarFileError,
    )
  })
})
