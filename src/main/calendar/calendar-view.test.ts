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
      generatedAt: null,
      sourceKind: null,
    })
  })

  it('reads the connected file through the existing reader and maps only view fields', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'work.ics')
    writeFileSync(path, ICS)
    setCalendarPath(db, path)

    const view = await composeCalendarView({ database: db, now: NOW })

    expect(view.connected).toBe(true)
    expect(view.path).toBe('work.ics')
    expect(view.sourceKind).toBe('ics')
    expect(view.generatedAt).toBeNull()
    expect(view.events).toEqual([
      {
        uid: 'standup',
        summary: 'Standup',
        startsAt: Date.UTC(2026, 3, 1, 9, 15),
        endsAt: Date.UTC(2026, 3, 1, 9, 45),
        location: 'Room 1',
        allDay: false,
        attendees: 0,
        attendeeNames: [],
        conflict: false,
        prep: [
          'Review the agenda so you walk in knowing the point',
          'Note the one decision you need from this meeting',
          'Decide what you will offer to own afterwards',
        ],
      },
      {
        uid: 'holiday',
        summary: 'Holiday',
        startsAt: new Date(2026, 3, 2).getTime(),
        endsAt: new Date(2026, 3, 3).getTime(),
        location: null,
        allDay: true,
        attendees: 0,
        attendeeNames: [],
        conflict: false,
        prep: [
          'Review the agenda so you walk in knowing the point',
          'Note the one decision you need from this meeting',
          'Decide what you will offer to own afterwards',
        ],
      },
    ])
  })

  it('flags only the overlapping occurrence of a recurring event, never its entire series', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'work.ics')
    const calendar = ICS.replace('UID:holiday', 'UID:standup').replace(
      'END:VCALENDAR',
      [
        'BEGIN:VEVENT',
        'UID:other',
        'SUMMARY:Overlap',
        'DTSTART:20260401T093000Z',
        'DTEND:20260401T100000Z',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:standup',
        'SUMMARY:Later standup',
        'DTSTART:20260403T091500Z',
        'DTEND:20260403T094500Z',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    )
    writeFileSync(path, calendar)
    setCalendarPath(db, path)

    const { events } = await composeCalendarView({ database: db, now: NOW })
    expect(events.map((event) => [event.summary, event.conflict])).toEqual([
      ['Standup', true],
      ['Overlap', true],
      ['Holiday', false],
      ['Later standup', false],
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

  // Negative control: connected-and-empty (valid file, nothing ahead) is a
  // successful empty view, distinct from the unreadable error above.
  it('reads a connected file with nothing ahead as empty, not unreadable', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'past.ics')
    writeFileSync(
      path,
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:old',
        'SUMMARY:Old',
        'DTSTART:20260301T100000Z',
        'DTEND:20260301T110000Z',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    )
    setCalendarPath(db, path)

    await expect(composeCalendarView({ database: db, now: NOW })).resolves.toMatchObject({
      connected: true,
      path: 'past.ics',
      events: [],
      sourceKind: 'ics',
    })
  })

  it('flags overlapping timed events, never all-day, and caps prep at six', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'calendar_sync.json')
    writeFileSync(
      path,
      JSON.stringify({
        generatedAt: '2026-04-01T07:00:00Z',
        events: [
          {
            id: 'first',
            subject: 'First',
            start: '2026-04-01T10:00:00Z',
            end: '2026-04-01T11:00:00Z',
            attendees: ['Ada', 'Alan', 'Grace', 'Edsger', 'Barbara', 'Donald', 'Radia', 'Margaret'],
          },
          {
            id: 'second',
            subject: 'Second',
            start: '2026-04-01T10:30:00Z',
            end: '2026-04-01T11:30:00Z',
            attendees: 6,
          },
          {
            id: 'holiday',
            subject: 'Holiday',
            start: '2026-04-01',
            attendees: ['Ada'],
          },
          {
            id: 'later',
            subject: 'Later',
            start: '2026-04-01T13:00:00Z',
            end: '2026-04-01T14:00:00Z',
          },
        ],
      }),
    )
    setCalendarPath(db, path)

    const view = await composeCalendarView({ database: db, now: NOW })
    const byUid = new Map(view.events.map((event) => [event.uid, event]))

    expect(view).toMatchObject({
      connected: true,
      sourceKind: 'flow',
      generatedAt: Date.UTC(2026, 3, 1, 7),
    })
    // Both overlapping timed meetings carry the conflict flag.
    expect(byUid.get('first')).toMatchObject({ conflict: true, attendees: 8 })
    expect(byUid.get('second')).toMatchObject({ conflict: true, attendees: 6, attendeeNames: [] })
    // The all-day event overlaps in clock terms but never conflicts.
    expect(byUid.get('holiday')).toMatchObject({ conflict: false, allDay: true })
    expect(byUid.get('later')).toMatchObject({ conflict: false })
    // Prep: confirm-with per named attendee plus generic steps, capped at 6.
    expect(byUid.get('first')?.prep).toEqual([
      'Confirm with Ada',
      'Confirm with Alan',
      'Confirm with Grace',
      'Confirm with Edsger',
      'Confirm with Barbara',
      'Confirm with Donald',
    ])
    expect(byUid.get('second')?.prep).toHaveLength(3)
    expect(byUid.get('holiday')?.prep[0]).toBe('Confirm with Ada')
  })

  // Negative control: a flow file gone unreadable after connect is an error,
  // not a quietly empty calendar.
  it('keeps a malformed flow file an unreadable typed error', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'calendar_sync.json')
    writeFileSync(path, '{broken json')
    setCalendarPath(db, path)

    await expect(composeCalendarView({ database: db, now: NOW })).rejects.toMatchObject({
      name: 'CalendarFileError',
      code: 'unreadable',
    })
  })

  // Pins the touching-endpoint boundary: back-to-back timed meetings share
  // only an endpoint, so neither conflicts (strict overlap, not touching).
  it('does not flag timed events that only touch at an endpoint', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'touching.json')
    writeFileSync(
      path,
      JSON.stringify({
        generatedAt: '2026-04-01T07:00:00Z',
        events: [
          {
            id: 'first',
            subject: 'First',
            start: '2026-04-01T10:00:00Z',
            end: '2026-04-01T11:00:00Z',
          },
          {
            id: 'second',
            subject: 'Second',
            start: '2026-04-01T11:00:00Z',
            end: '2026-04-01T12:00:00Z',
          },
        ],
      }),
    )
    setCalendarPath(db, path)

    const view = await composeCalendarView({ database: db, now: NOW })
    expect(view.events.map((event) => [event.uid, event.conflict])).toEqual([
      ['first', false],
      ['second', false],
    ])
  })

  // Pins prep dedupe: a repeated attendee name yields one Confirm step, so
  // no duplicate step (or duplicate renderer key) survives.
  it('dedupes repeated attendee names in prep', async () => {
    const { db, dir } = setup()
    const path = join(dir, 'dupes.json')
    writeFileSync(
      path,
      JSON.stringify({
        events: [
          {
            id: 'dupes',
            subject: 'Dupes',
            start: '2026-04-01T10:00:00Z',
            end: '2026-04-01T11:00:00Z',
            attendees: ['Ada Lovelace', 'Ada Lovelace', 'Alan Turing'],
          },
        ],
      }),
    )
    setCalendarPath(db, path)

    const view = await composeCalendarView({ database: db, now: NOW })
    expect(view.events[0]?.prep).toEqual([
      'Confirm with Ada Lovelace',
      'Confirm with Alan Turing',
      'Review the agenda so you walk in knowing the point',
      'Note the one decision you need from this meeting',
      'Decide what you will offer to own afterwards',
    ])
  })
})
