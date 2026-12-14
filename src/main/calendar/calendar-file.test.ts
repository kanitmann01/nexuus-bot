// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_ATTENDEE_COUNT } from '../../shared/calendar'
import {
  CalendarFileError,
  MAX_CALENDAR_FILE_BYTES,
  parseCalendarDate,
  parseFlowTimestamp,
  readCalendarDocument,
  readCalendarEvents,
  validateCalendarFile,
} from './calendar-file'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const calendarFile = (content: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-calendar-file-'))
  dirs.push(dir)
  const path = join(dir, 'calendar.ics')
  writeFileSync(path, content)
  return path
}

const NOW = Date.UTC(2026, 3, 1, 9) // 2026-04-01T09:00Z

const ics = (...events: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n')

const event = (lines: string[]): string => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n')

describe('parseCalendarDate', () => {
  it('reads UTC date-times, whole local days and floating local times', () => {
    expect(parseCalendarDate('20260401T093000Z')).toBe(Date.UTC(2026, 3, 1, 9, 30))
    // A date-only value is a local day, not UTC midnight.
    expect(parseCalendarDate('20260401')).toBe(new Date(2026, 3, 1).getTime())
    expect(parseCalendarDate('20260401T093000')).toBe(new Date(2026, 3, 1, 9, 30).getTime())
  })

  it('keeps every digit of a far-future year', () => {
    expect(parseCalendarDate('22861120T174641Z')).toBe(Date.UTC(2286, 10, 20, 17, 46, 41))
  })

  it('returns null for anything it cannot read', () => {
    expect(parseCalendarDate('')).toBeNull()
    expect(parseCalendarDate('2026-04-01')).toBeNull()
    expect(parseCalendarDate('20260401T09')).toBeNull()
  })
})

describe('readCalendarEvents', () => {
  it('reads upcoming events, sorted by start and within the horizon', async () => {
    const path = calendarFile(
      ics(
        event(['UID:later', 'SUMMARY:Later', 'DTSTART:20260402T100000Z', 'DTEND:20260402T110000Z']),
        event(['UID:past', 'SUMMARY:Past', 'DTSTART:20260330T100000Z', 'DTEND:20260330T110000Z']),
        event([
          'UID:ongoing',
          'SUMMARY:Ongoing',
          'DTSTART:20260401T083000Z',
          'DTEND:20260401T093000Z',
        ]),
        event(['UID:sooner', 'SUMMARY:Sooner', 'DTSTART:20260401T120000Z', 'LOCATION:Room 4']),
      ),
    )
    expect((await readCalendarEvents({ path, now: NOW })).map((entry) => entry.uid)).toEqual([
      'ongoing',
      'sooner',
      'later',
    ])
    expect((await readCalendarEvents({ path, now: NOW }))[1]).toMatchObject({
      summary: 'Sooner',
      startsAt: Date.UTC(2026, 3, 1, 12),
      endsAt: null,
      location: 'Room 4',
    })
  })

  it('unfolds wrapped lines and decodes text escapes, keeping unicode', async () => {
    const path = calendarFile(
      ics(
        event([
          'UID:événement-日本語-👍',
          'SUMMARY:Réunion budget\\, 日本語',
          '  and a folded tail',
          'DTSTART:20260401T120000Z',
          'LOCATION:Salle 2\\; bâtiment A',
        ]),
      ),
    )
    const [entry] = await readCalendarEvents({ path, now: NOW })
    expect(entry?.summary).toBe('Réunion budget, 日本語 and a folded tail')
    expect(entry?.location).toBe('Salle 2; bâtiment A')
    expect(entry?.uid).toBe('événement-日本語-👍')
  })

  it('does not let a nested VALARM overwrite its VEVENT', async () => {
    const path = calendarFile(
      ics(
        event([
          'UID:parent',
          'SUMMARY:Parent event',
          'DTSTART:20260401T120000Z',
          'BEGIN:VALARM',
          'UID:alarm',
          'SUMMARY:Alarm!',
          'DTSTART:20260401T110000Z',
          'END:VALARM',
        ]),
      ),
    )
    expect(await readCalendarEvents({ path, now: NOW })).toEqual([
      {
        uid: 'parent',
        summary: 'Parent event',
        startsAt: Date.UTC(2026, 3, 1, 12),
        endsAt: null,
        location: null,
        allDay: false,
        attendees: 0,
        attendeeNames: [],
      },
    ])
  })

  it('keeps a whole-day event through its local day, ending at the next local midnight', async () => {
    const today = new Date()
    const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`
    const evening = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 19).getTime()
    const path = calendarFile(ics(event(['UID:all-day', `DTSTART:${ymd}`, 'SUMMARY:All day'])))

    const [entry] = await readCalendarEvents({ path, now: evening })
    expect(entry?.uid).toBe('all-day')
    expect(entry?.allDay).toBe(true)
    expect(entry?.endsAt).toBe(
      new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime(),
    )
  })

  it('names an untitled event and skips one with no start', async () => {
    const path = calendarFile(
      ics(
        event(['UID:no-start', 'SUMMARY:No start']),
        event(['UID:untitled', 'DTSTART:20260401T120000Z']),
      ),
    )
    expect(await readCalendarEvents({ path, now: NOW })).toEqual([
      {
        uid: 'untitled',
        summary: 'Untitled event',
        startsAt: Date.UTC(2026, 3, 1, 12),
        endsAt: null,
        location: null,
        allDay: false,
        attendees: 0,
        attendeeNames: [],
      },
    ])
  })

  it('caps the result at the limit', async () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      event([
        `UID:e${index}`,
        `SUMMARY:E${index}`,
        `DTSTART:20260401T${String(10 + index).padStart(2, '0')}0000Z`,
      ]),
    )
    expect(
      await readCalendarEvents({ path: calendarFile(ics(...many)), now: NOW, limit: 3 }),
    ).toHaveLength(3)
  })

  it('survives junk lines and an unclosed event', async () => {
    const path = calendarFile(
      ics(
        'not a property',
        event(['UID:ok', 'SUMMARY:Ok', 'DTSTART:20260401T120000Z']),
        'BEGIN:VEVENT',
        'SUMMARY:Truncated',
      ),
    )
    expect((await readCalendarEvents({ path, now: NOW })).map((entry) => entry.uid)).toEqual(['ok'])
  })

  it('reports a missing file as a typed error', async () => {
    const path = join(tmpdir(), 'nexuus-does-not-exist', 'calendar.ics')
    await expect(readCalendarEvents({ path, now: NOW })).rejects.toMatchObject({
      name: 'CalendarFileError',
      code: 'file_missing',
    })
  })

  it('refuses a file over the size cap', async () => {
    const path = calendarFile('x'.repeat(MAX_CALENDAR_FILE_BYTES + 1))
    await expect(readCalendarEvents({ path, now: NOW })).rejects.toBeInstanceOf(CalendarFileError)
    await expect(readCalendarEvents({ path, now: NOW })).rejects.toMatchObject({
      code: 'file_too_large',
    })
  })

  // Pins that a UTF-8 BOM does not hide the first component from the reader.
  it('reads the first component when the file starts with a UTF-8 BOM', async () => {
    const path = calendarFile(
      `\uFEFF${event(['UID:bom', 'SUMMARY:With BOM', 'DTSTART:20260401T120000Z'])}`,
    )
    expect((await readCalendarEvents({ path, now: NOW })).map((entry) => entry.uid)).toEqual([
      'bom',
    ])
  })
})

describe('parseFlowTimestamp', () => {
  it('reads Z as UTC, naive as local, date-only as a whole local day, and offsets', () => {
    expect(parseFlowTimestamp('2026-04-01T09:30:00Z')).toEqual({
      at: Date.UTC(2026, 3, 1, 9, 30),
      allDay: false,
    })
    expect(parseFlowTimestamp('2026-04-01T09:30:00')).toEqual({
      at: new Date(2026, 3, 1, 9, 30).getTime(),
      allDay: false,
    })
    expect(parseFlowTimestamp('2026-04-01')).toEqual({
      at: new Date(2026, 3, 1).getTime(),
      allDay: true,
    })
    expect(parseFlowTimestamp('2026-04-01T11:30:00+02:00')?.at).toBe(Date.UTC(2026, 3, 1, 9, 30))
  })

  // Pins the Power Automate utcNow() default shape (7 fractional digits):
  // fractions of 1-9 digits truncate to milliseconds, offsets included.
  it('reads 1-9 digit fractions to the millisecond, Z and offset alike', () => {
    expect(parseFlowTimestamp('2026-04-01T09:30:00.1234567Z')?.at).toBe(
      Date.UTC(2026, 3, 1, 9, 30, 0, 123),
    )
    expect(parseFlowTimestamp('2026-04-01T11:30:00.1234567+02:00')?.at).toBe(
      Date.UTC(2026, 3, 1, 9, 30, 0, 123),
    )
    expect(parseFlowTimestamp('2026-04-01T09:30:00.5Z')?.at).toBe(
      Date.UTC(2026, 3, 1, 9, 30, 0, 500),
    )
    expect(parseFlowTimestamp('2026-04-01T09:30:00.12Z')?.at).toBe(
      Date.UTC(2026, 3, 1, 9, 30, 0, 120),
    )
    expect(parseFlowTimestamp('2026-04-01T09:30:00.123456789Z')?.at).toBe(
      Date.UTC(2026, 3, 1, 9, 30, 0, 123),
    )
  })

  it('returns null for anything it cannot read', () => {
    expect(parseFlowTimestamp('2026-04-01T09:30:00.Z')).toBeNull()
    expect(parseFlowTimestamp('2026-04-01T09:30:00.')).toBeNull()
    expect(parseFlowTimestamp('2026-13-01T09:00:00Z')).toBeNull()
    expect(parseFlowTimestamp('tomorrow')).toBeNull()
    expect(parseFlowTimestamp(42)).toBeNull()
    expect(parseFlowTimestamp(undefined)).toBeNull()
  })
})

const flowFile = (document: unknown): string =>
  calendarFile(typeof document === 'string' ? document : JSON.stringify(document))

describe('readCalendarDocument flow JSON', () => {
  it('reads count-form attendees with no invented names', async () => {
    const path = flowFile({
      generatedAt: '2026-04-01T08:00:00Z',
      events: [
        {
          id: 'counted',
          subject: 'Big sync',
          start: '2026-04-01T12:00:00Z',
          end: '2026-04-01T13:00:00Z',
          location: 'Hall A',
          attendees: 6,
        },
      ],
    })
    const document = await readCalendarDocument({ path, now: NOW })
    expect(document.sourceKind).toBe('flow')
    expect(document.generatedAt).toBe(Date.UTC(2026, 3, 1, 8))
    expect(document.events).toEqual([
      {
        uid: 'counted',
        summary: 'Big sync',
        startsAt: Date.UTC(2026, 3, 1, 12),
        endsAt: Date.UTC(2026, 3, 1, 13),
        location: 'Hall A',
        allDay: false,
        attendees: 6,
        attendeeNames: [],
      },
    ])
  })

  // Pins the documented Power Automate utcNow() default (7 fractional
  // digits) end to end: generatedAt and event start/end both parse.
  it('reads 7-digit fractional timestamps for generatedAt, start and end', async () => {
    const path = flowFile({
      generatedAt: '2026-04-01T08:00:00.1234567Z',
      events: [
        {
          id: 'seven-digit',
          subject: 'UtcNow shape',
          start: '2026-04-01T12:00:00.1234567Z',
          end: '2026-04-01T13:00:00.1234567Z',
          attendees: 2,
        },
      ],
    })
    const document = await readCalendarDocument({ path, now: NOW })
    expect(document.generatedAt).toBe(Date.UTC(2026, 3, 1, 8, 0, 0, 123))
    expect(document.events).toMatchObject([
      {
        uid: 'seven-digit',
        startsAt: Date.UTC(2026, 3, 1, 12, 0, 0, 123),
        endsAt: Date.UTC(2026, 3, 1, 13, 0, 0, 123),
      },
    ])
    await expect(validateCalendarFile(path)).resolves.toBeUndefined()
  })

  it('reads name-form attendees so the list implies the count', async () => {
    const path = flowFile({
      events: [
        {
          id: 'named',
          subject: 'Pairing',
          start: '2026-04-01T12:00:00Z',
          attendees: [' Ada Lovelace ', 'Alan Turing', ''],
        },
      ],
    })
    const [entry] = await readCalendarEvents({ path, now: NOW })
    expect(entry).toMatchObject({
      attendees: 2,
      attendeeNames: ['Ada Lovelace', 'Alan Turing'],
    })
  })

  // Pins the bounds: reader output never carries unbounded names or counts.
  it('bounds attendee names, name length and counts', async () => {
    const many = Array.from({ length: 30 }, (_, index) => `Person ${index}`)
    const path = flowFile({
      events: [
        {
          id: 'many',
          subject: 'Many',
          start: '2026-04-01T12:00:00Z',
          attendees: ['x'.repeat(200), ...many],
        },
        {
          id: 'huge-count',
          subject: 'Huge',
          start: '2026-04-01T13:00:00Z',
          attendees: 999_999,
        },
      ],
    })
    const events = await readCalendarEvents({ path, now: NOW })
    expect(events[0]).toMatchObject({ attendees: 31 })
    expect(events[0]?.attendeeNames).toHaveLength(20)
    // The 200-char name sits inside the first 20, so its truncation is pinned.
    expect(events[0]?.attendeeNames[0]).toBe('x'.repeat(80))
    expect(events[0]?.attendeeNames[0]).toHaveLength(80)
    expect(events[0]?.attendeeNames[1]).toBe('Person 0')
    expect(events[1]).toMatchObject({ attendees: MAX_ATTENDEE_COUNT, attendeeNames: [] })
  })

  it('keeps timestamp kinds: naive local, Z UTC, date-only all-day', async () => {
    const path = flowFile({
      events: [
        { id: 'naive', subject: 'Naive', start: '2026-04-01T12:00:00' },
        { id: 'zoned', subject: 'Zoned', start: '2026-04-01T12:00:00Z' },
        { id: 'day', subject: 'Day', start: '2026-04-02' },
      ],
    })
    const events = await readCalendarEvents({ path, now: NOW })
    const byId = new Map(events.map((entry) => [entry.uid, entry]))
    expect(byId.get('naive')?.startsAt).toBe(new Date(2026, 3, 1, 12).getTime())
    expect(byId.get('zoned')?.startsAt).toBe(Date.UTC(2026, 3, 1, 12))
    expect(byId.get('day')).toMatchObject({
      allDay: true,
      startsAt: new Date(2026, 3, 2).getTime(),
      endsAt: new Date(2026, 3, 3).getTime(),
    })
  })

  it('skips unreadable entries but keeps readable ones in the window', async () => {
    const path = flowFile({
      events: [
        { id: 'no-start', subject: 'No start' },
        'not an event',
        { id: 'ok', subject: 'Ok', start: '2026-04-01T12:00:00Z' },
        { id: 'past', subject: 'Past', start: '2026-03-01T12:00:00Z', end: '2026-03-01T13:00:00Z' },
      ],
    })
    expect((await readCalendarEvents({ path, now: NOW })).map((entry) => entry.uid)).toEqual(['ok'])
  })

  // Negative control: malformed flow JSON is unreadable, never an empty list.
  it('throws a typed unreadable error for malformed JSON and wrong shape', async () => {
    await expect(
      readCalendarEvents({ path: flowFile('{not json'), now: NOW }),
    ).rejects.toMatchObject({
      name: 'CalendarFileError',
      code: 'unreadable',
    })
    await expect(
      readCalendarEvents({ path: flowFile({ generatedAt: '2026-04-01T08:00:00Z' }), now: NOW }),
    ).rejects.toMatchObject({ code: 'unreadable' })
  })
})

describe('readCalendarEvents iCalendar attendees', () => {
  it('counts ATTENDEE lines and reads CN names, quoted or bare', async () => {
    const path = calendarFile(
      ics(
        event([
          'UID:with-people',
          'SUMMARY:People meeting',
          'DTSTART:20260401T120000Z',
          'ATTENDEE;CN=Ada Lovelace:mailto:ada@example.com',
          'ATTENDEE;CN="Alan Turing":mailto:alan@example.com',
          'ATTENDEE:mailto:noname@example.com',
        ]),
      ),
    )
    const [entry] = await readCalendarEvents({ path, now: NOW })
    expect(entry).toMatchObject({
      attendees: 3,
      attendeeNames: ['Ada Lovelace', 'Alan Turing'],
    })
  })

  it('reports the latest DTSTAMP as the iCalendar generatedAt', async () => {
    const path = calendarFile(
      ics(
        event([
          'UID:stamped',
          'SUMMARY:Stamped',
          'DTSTAMP:20260401T070000Z',
          'DTSTART:20260401T120000Z',
        ]),
      ),
    )
    const document = await readCalendarDocument({ path, now: NOW })
    expect(document).toMatchObject({
      sourceKind: 'ics',
      generatedAt: Date.UTC(2026, 3, 1, 7),
    })
  })
})

describe('validateCalendarFile', () => {
  // Pins the guard that keeps a non-calendar out of the store: only a file the
  // reader understands may be persisted as the connected calendar.
  it('accepts a real iCalendar file with an event', async () => {
    const path = calendarFile(ics(event(['UID:ok', 'SUMMARY:Ok', 'DTSTART:20260401T120000Z'])))
    await expect(validateCalendarFile(path)).resolves.toBeUndefined()
  })

  it('refuses a directory path as a missing file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-calendar-dir-'))
    dirs.push(dir)
    await expect(validateCalendarFile(dir)).rejects.toMatchObject({ code: 'file_missing' })
  })

  it('refuses a file over the size cap', async () => {
    const path = calendarFile('x'.repeat(MAX_CALENDAR_FILE_BYTES + 1))
    await expect(validateCalendarFile(path)).rejects.toMatchObject({ code: 'file_too_large' })
  })

  it('refuses text with no event block', async () => {
    const path = calendarFile('this is not a calendar')
    await expect(validateCalendarFile(path)).rejects.toMatchObject({
      code: 'no_events',
      message: expect.stringContaining('not an iCalendar file'),
    })
  })

  it('refuses a calendar with no VEVENT even when VCALENDAR is present', async () => {
    const path = calendarFile(['BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR'].join('\r\n'))
    await expect(validateCalendarFile(path)).rejects.toMatchObject({ code: 'no_events' })
  })

  // Pins the BOM guard: the reader accepts this file, so validation must too.
  it('accepts a file with a UTF-8 BOM', async () => {
    const path = calendarFile(
      `\uFEFF${ics(event(['UID:bom', 'SUMMARY:With BOM', 'DTSTART:20260401T120000Z']))}`,
    )
    await expect(validateCalendarFile(path)).resolves.toBeUndefined()
  })

  it('matches component names case-insensitively like the parser', async () => {
    const path = calendarFile(
      [
        'begin:vcalendar',
        'begin:vevent',
        'DTSTART:20260401T120000Z',
        'end:vevent',
        'end:vcalendar',
      ].join('\n'),
    )
    await expect(validateCalendarFile(path)).resolves.toBeUndefined()
  })

  it('accepts a flow file with at least one readable event', async () => {
    const path = flowFile({
      generatedAt: '2026-04-01T08:00:00Z',
      events: [{ id: 'ok', subject: 'Ok', start: '2026-04-01T12:00:00Z', attendees: ['Ada'] }],
    })
    await expect(validateCalendarFile(path)).resolves.toBeUndefined()
  })

  it('accepts a flow file whose readable events are all in the past', async () => {
    const path = flowFile({
      events: [{ id: 'old', subject: 'Old', start: '2020-01-01T12:00:00Z' }],
    })
    await expect(validateCalendarFile(path)).resolves.toBeUndefined()
  })

  // Negative controls: a malformed or empty flow file is refused, so the
  // connect path persists nothing for it.
  it('refuses malformed JSON, wrong shape and zero readable events', async () => {
    for (const content of [
      '{not json',
      JSON.stringify({ events: 'nope' }),
      JSON.stringify({ events: [] }),
      JSON.stringify({ events: [{ id: 'no-start', subject: 'No start' }] }),
      JSON.stringify({ generatedAt: '2026-04-01T08:00:00Z' }),
    ]) {
      await expect(validateCalendarFile(flowFile(content))).rejects.toMatchObject({
        code: 'no_events',
        message: expect.stringContaining('not a calendar flow file'),
      })
    }
  })
})
