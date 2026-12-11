// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CalendarFileError,
  MAX_CALENDAR_FILE_BYTES,
  parseCalendarDate,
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
})
