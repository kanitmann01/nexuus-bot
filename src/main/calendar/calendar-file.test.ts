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
  it('reads UTC date-times, dates and floating local times', () => {
    expect(parseCalendarDate('20260401T093000Z')).toBe(Date.UTC(2026, 3, 1, 9, 30))
    expect(parseCalendarDate('20260401')).toBe(Date.UTC(2026, 3, 1))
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
  it('reads upcoming events, sorted by start and within the horizon', () => {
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
    expect(readCalendarEvents({ path, now: NOW }).map((entry) => entry.uid)).toEqual([
      'ongoing',
      'sooner',
      'later',
    ])
    expect(readCalendarEvents({ path, now: NOW })[1]).toMatchObject({
      summary: 'Sooner',
      startsAt: Date.UTC(2026, 3, 1, 12),
      endsAt: null,
      location: 'Room 4',
    })
  })

  it('unfolds wrapped lines and decodes text escapes, keeping unicode', () => {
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
    const [entry] = readCalendarEvents({ path, now: NOW })
    expect(entry?.summary).toBe('Réunion budget, 日本語 and a folded tail')
    expect(entry?.location).toBe('Salle 2; bâtiment A')
    expect(entry?.uid).toBe('événement-日本語-👍')
  })

  it('names an untitled event and skips one with no start', () => {
    const path = calendarFile(
      ics(
        event(['UID:no-start', 'SUMMARY:No start']),
        event(['UID:untitled', 'DTSTART:20260401T120000Z']),
      ),
    )
    expect(readCalendarEvents({ path, now: NOW })).toEqual([
      {
        uid: 'untitled',
        summary: 'Untitled event',
        startsAt: Date.UTC(2026, 3, 1, 12),
        endsAt: null,
        location: null,
      },
    ])
  })

  it('caps the result at the limit', () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      event([
        `UID:e${index}`,
        `SUMMARY:E${index}`,
        `DTSTART:20260401T${String(10 + index).padStart(2, '0')}0000Z`,
      ]),
    )
    expect(
      readCalendarEvents({ path: calendarFile(ics(...many)), now: NOW, limit: 3 }),
    ).toHaveLength(3)
  })

  it('survives junk lines and an unclosed event', () => {
    const path = calendarFile(
      ics(
        'not a property',
        event(['UID:ok', 'SUMMARY:Ok', 'DTSTART:20260401T120000Z']),
        'BEGIN:VEVENT',
        'SUMMARY:Truncated',
      ),
    )
    expect(readCalendarEvents({ path, now: NOW }).map((entry) => entry.uid)).toEqual(['ok'])
  })

  it('reports a missing file as a typed error', () => {
    const path = join(tmpdir(), 'nexuus-does-not-exist', 'calendar.ics')
    try {
      readCalendarEvents({ path, now: NOW })
      throw new Error('expected the read to throw')
    } catch (error) {
      expect(error).toBeInstanceOf(CalendarFileError)
      expect((error as CalendarFileError).code).toBe('file_missing')
    }
  })

  it('refuses a file over the size cap', () => {
    const path = calendarFile('x'.repeat(MAX_CALENDAR_FILE_BYTES + 1))
    try {
      readCalendarEvents({ path, now: NOW })
      throw new Error('expected the read to throw')
    } catch (error) {
      expect((error as CalendarFileError).code).toBe('file_too_large')
    }
  })
})
