// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readCalendarEvents } from '../calendar/calendar-file'
import { clearCalendarPath, setCalendarPath } from '../calendar/calendar-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { readReviewCalendar } from './follow-through-calendar'

const NOW = Date.UTC(2026, 11, 16, 12)
const occurrence = (title: string, props: readonly string[]): string =>
  ['BEGIN:VEVENT', `SUMMARY:${title}`, ...props, 'END:VEVENT'].join('\r\n')
const inCalendar = (...events: string[]): string =>
  ['BEGIN:VCALENDAR', ...events, 'END:VCALENDAR'].join('\r\n')

const temp: string[] = []
const opened: DatabaseHandle[] = []
const folder = (): string => {
  const result = mkdtempSync(join(tmpdir(), 'nexuus-review-calendar-'))
  temp.push(result)
  return result
}
const open = (path: string): DatabaseHandle => {
  const result = openDatabase(path)
  opened.push(result)
  return result
}
afterEach(() => {
  for (const database of opened.splice(0)) if (database.sqlite.open) database.sqlite.close()
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('readReviewCalendar', () => {
  it('does not authorize a completed event from an unfinished calendar export', async () => {
    const dir = folder()
    const db = open(dir)
    const path = join(dir, 'fixture.ics')
    writeFileSync(
      path,
      'BEGIN:VCALENDAR\r\n' +
        occurrence('Completed event in truncated export', ['UID:one', 'DTSTART:20261216T130000Z']),
    )
    setCalendarPath(db, path)
    expect((await readCalendarEvents({ path, now: NOW })).map(({ summary }) => summary)).toEqual([
      'Completed event in truncated export',
    ])
    expect(await readReviewCalendar(db, NOW)).toEqual({ state: 'unavailable', occurrences: [] })
  })

  it('withholds duplicated fields, recurrence and conflicting time-zone encodings without changing Calendar display', async () => {
    const dir = folder()
    const db = open(dir)
    const path = join(dir, 'fixture.ics')
    writeFileSync(
      path,
      inCalendar(
        occurrence('Plain valid event', ['UID:plain', 'DTSTART:20261216T130000Z']),
        occurrence('Twice-named identity', ['UID:one', 'UID:two', 'DTSTART:20261216T131000Z']),
        occurrence('Possibly shares first ID', ['UID:one', 'DTSTART:20261216T150000Z']),
        occurrence('Twice-stated start', [
          'UID:three',
          'DTSTART:20261216T132000Z',
          'DTSTART:20261216T133000Z',
        ]),
        occurrence('Recurring master excluded', [
          'UID:series',
          'DTSTART:20261216T134000Z',
          'RRULE:FREQ=DAILY',
          'EXDATE:20261216T134000Z',
        ]),
        occurrence('Detached occurrence excluded', [
          'UID:series',
          'DTSTART:20261216T135000Z',
          'RECURRENCE-ID:20261216T134000Z',
        ]),
        occurrence('Conflicting zone', [
          'UID:zone',
          'DTSTART;TZID=America/Chicago:20261216T140000Z',
        ]),
      ),
    )
    setCalendarPath(db, path)
    expect(await readCalendarEvents({ path, now: NOW })).toHaveLength(7)
    expect((await readReviewCalendar(db, NOW)).occurrences.map(({ title }) => title)).toEqual([
      'Plain valid event',
    ])
  })
  it('binds only explicit, absolute, unique occurrences and hides paths and source UIDs', async () => {
    const dir = folder()
    const db = open(dir)
    const path = join(dir, 'fixture.ics')
    writeFileSync(
      path,
      inCalendar(
        occurrence('Just finished', ['UID:private-uid', 'DTSTART:20261216T100000Z']),
        occurrence('Next review', ['UID:private-uid', 'DTSTART:20261216T140000Z']),
        occurrence('Floating', ['UID:floating', 'DTSTART:20261216T130000']),
        occurrence('All day', ['UID:all-day', 'DTSTART:20261216']),
        occurrence('Fallback excluded', ['DTSTART:20261216T130000Z']),
        occurrence('Cancelled', ['UID:cancelled', 'DTSTART:20261216T130000Z', 'STATUS:CANCELLED']),
        occurrence('Duplicate one', ['UID:duplicate', 'DTSTART:20261216T130000Z']),
        occurrence('Duplicate two', ['UID:duplicate', 'DTSTART:20261216T130000Z']),
        occurrence('Lookalike', ['UID:lookalike-1', 'DTSTART:20261216T130000Z']),
        occurrence('Lookalike', ['UID:lookalike-2', 'DTSTART:20261216T130001Z']),
      ) +
        '\r\n' +
        occurrence('Stray', ['UID:stray', 'DTSTART:20261216T130000Z']),
    )
    setCalendarPath(db, path)
    const result = await readReviewCalendar(db, NOW)
    expect(result.state).toBe('ready')
    expect(result.occurrences.map(({ title }) => title)).toEqual(['Just finished', 'Next review'])
    expect(result.occurrences[0]?.link.uid).toBe(result.occurrences[1]?.link.uid)
    expect(result.occurrences[0]).toMatchObject({ sourceLabel: 'fixture.ics', sample: false })
    expect(JSON.stringify(result)).not.toContain('private-uid')
    expect(JSON.stringify(result)).not.toContain(dir)
  })

  it('keeps identity across restart, changes event fingerprint on edit, and invalidates reconnect', async () => {
    const dir = folder()
    let db = open(dir)
    const path = join(dir, 'fixture.ics')
    const write = (title: string): void =>
      writeFileSync(
        path,
        inCalendar(occurrence(title, ['UID:unchanged', 'DTSTART:20261216T130000Z'])),
      )
    write('First title')
    setCalendarPath(db, path)
    const crossed = readReviewCalendar(db, NOW)
    setCalendarPath(db, path)
    await expect(crossed).resolves.toEqual({ state: 'unavailable', occurrences: [] })
    const first = (await readReviewCalendar(db, NOW)).occurrences[0]?.link
    expect(first).toBeDefined()
    db.sqlite.close()
    db = open(dir)
    expect((await readReviewCalendar(db, NOW)).occurrences[0]?.link).toEqual(first)
    write('Renamed event')
    const second = (await readReviewCalendar(db, NOW)).occurrences[0]?.link
    expect(second?.uid).toBe(first?.uid)
    expect(second?.fingerprint).not.toBe(first?.fingerprint)
    clearCalendarPath(db)
    expect(await readReviewCalendar(db, NOW)).toEqual({ state: 'missing', occurrences: [] })
    setCalendarPath(db, path)
    expect((await readReviewCalendar(db, NOW)).occurrences[0]?.link.sourceId).not.toBe(
      first?.sourceId,
    )
  })

  it('fails closed on stale or malformed flow and excludes cancelled or floating events', async () => {
    const dir = folder()
    const db = open(dir)
    const path = join(dir, 'flow.json')
    setCalendarPath(db, path)
    const events = [
      { id: '1', subject: 'Zoned', start: '2026-12-16T13:00:00+00:00' },
      { id: '2', subject: 'Floating', start: '2026-12-16T13:00:00' },
      { id: '3', subject: 'Cancelled', start: '2026-12-16T13:00:00Z', isCancelled: true },
    ]
    writeFileSync(path, JSON.stringify({ generatedAt: '2026-12-16T03:00:00Z', events }))
    expect(await readReviewCalendar(db, NOW)).toEqual({ state: 'stale', occurrences: [] })
    writeFileSync(path, JSON.stringify({ generatedAt: '2026-12-16T11:00:00', events }))
    expect(await readReviewCalendar(db, NOW)).toEqual({ state: 'stale', occurrences: [] })
    writeFileSync(path, JSON.stringify({ generatedAt: '2026-12-16T11:00:00Z', events }))
    expect((await readReviewCalendar(db, NOW)).occurrences.map(({ title }) => title)).toEqual([
      'Zoned',
    ])
    writeFileSync(path, '{')
    expect(await readReviewCalendar(db, NOW)).toEqual({ state: 'unavailable', occurrences: [] })
  })
})
