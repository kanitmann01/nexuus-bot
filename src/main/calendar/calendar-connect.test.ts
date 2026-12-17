// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createCalendarConnectApi } from './calendar-connect'
import { getCalendarPath, setCalendarPath } from './calendar-store'
import { composeCalendarView } from './calendar-view'

const NOW = Date.UTC(2026, 3, 1, 9) // 2026-04-01T09:00Z

const directories: string[] = []
const handles: DatabaseHandle[] = []

const fresh = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-connect-'))
  directories.push(directory)
  const handle = openDatabase(directory)
  handles.push(handle)
  return handle
}

const calendarFile = (content: string): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-connect-file-'))
  directories.push(directory)
  const path = join(directory, 'calendar.ics')
  writeFileSync(path, content)
  return path
}

const validCalendar = (): string =>
  calendarFile(
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:connect-one',
      'SUMMARY:Planning',
      'DTSTART:20260401T120000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'),
  )

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('createCalendarConnectApi', () => {
  it('stores a picked valid calendar and returns the connected view', async () => {
    const database = fresh()
    const path = validCalendar()
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => path),
      now: () => NOW,
    })

    const result = await api.pickFile()

    expect(getCalendarPath(database)).toBe(path)
    expect(result).toMatchObject({
      changed: true,
      view: {
        connected: true,
        path: 'calendar.ics',
        events: [{ uid: 'connect-one', summary: 'Planning' }],
      },
    })
  })

  // Pins that a cancel is reported as no change, so no renderer can show it as a connection.
  it('writes nothing on a cancelled dialog and reports only changed: false', async () => {
    const database = fresh()
    const path = validCalendar()
    setCalendarPath(database, path)
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => null),
      now: () => NOW,
    })

    const result = await api.pickFile()

    expect(getCalendarPath(database)).toBe(path)
    // A cancel carries no view, so it can never fail on an unreadable old file.
    expect(result).toEqual({ changed: false })
  })

  // Pins P3-1: a cancel with a stored file that no longer reads is still a quiet no-op.
  it('reports no change and no error on cancel when the stored file is missing', async () => {
    const database = fresh()
    setCalendarPath(database, join(tmpdir(), 'nexuus-does-not-exist', 'gone.ics'))
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => null),
      now: () => NOW,
    })

    await expect(api.pickFile()).resolves.toEqual({ changed: false })
  })

  it('leaves the connection unset when the chosen file is refused', async () => {
    const database = fresh()
    const path = calendarFile('this is not a calendar')
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => path),
      now: () => NOW,
    })

    await expect(api.pickFile()).rejects.toMatchObject({ code: 'no_events' })
    expect(getCalendarPath(database)).toBeNull()
  })

  // Pins the invariant: a refused replacement never loses the working connection.
  it('keeps the first connection and view when a replacement is refused', async () => {
    const database = fresh()
    const first = validCalendar()
    const junk = calendarFile('this is not a calendar')
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(junk),
      now: () => NOW,
    })

    const connected = await api.pickFile()
    if (!connected.changed) throw new Error('the first pick was expected to connect')
    await expect(api.pickFile()).rejects.toMatchObject({ code: 'no_events' })

    expect(getCalendarPath(database)).toBe(first)
    await expect(composeCalendarView({ database, now: NOW })).resolves.toEqual(connected.view)
  })

  it('clears the connection on disconnect and returns the not-connected view', async () => {
    const database = fresh()
    setCalendarPath(database, validCalendar())
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => null),
      now: () => NOW,
    })

    await expect(api.disconnect()).resolves.toEqual({
      connected: false,
      path: null,
      events: [],
      generatedAt: null,
      sourceKind: null,
    })
    expect(getCalendarPath(database)).toBeNull()
  })

  it('stores the resolved absolute path, never the raw dialog string', async () => {
    const database = fresh()
    const path = validCalendar()
    // A raw, un-normalised path: join() would hide the resolve() under test.
    const raw = `${path}/../calendar.ics`
    expect(raw).not.toBe(resolve(raw))
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => raw),
      now: () => NOW,
    })

    await api.pickFile()

    const stored = getCalendarPath(database)
    expect(stored).toBe(resolve(raw))
    expect(isAbsolute(stored ?? '')).toBe(true)
    expect(stored).not.toContain('..')
  })

  // Pins the real race: the chosen file vanishes after validation, before the view read.
  it('restores the previous file when the chosen file vanishes before the read', async () => {
    const database = fresh()
    const first = validCalendar()
    setCalendarPath(database, first)
    const chosen = validCalendar()
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => chosen),
      now: () => {
        rmSync(chosen)
        return NOW
      },
    })

    await expect(api.pickFile()).rejects.toMatchObject({ code: 'file_missing' })
    expect(getCalendarPath(database)).toBe(first)
  })

  it('stores a picked flow file and returns its connected flow view', async () => {
    const database = fresh()
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-connect-flow-'))
    directories.push(directory)
    const path = join(directory, 'calendar_sync.json')
    writeFileSync(
      path,
      JSON.stringify({
        generatedAt: '2026-04-01T08:00:00Z',
        events: [
          {
            id: 'flow-one',
            subject: 'Flow sync',
            start: '2026-04-01T12:00:00Z',
            attendees: ['Ada Lovelace'],
          },
        ],
      }),
    )
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => path),
      now: () => NOW,
    })

    const result = await api.pickFile()

    expect(getCalendarPath(database)).toBe(path)
    expect(result).toMatchObject({
      changed: true,
      view: {
        connected: true,
        path: 'calendar_sync.json',
        sourceKind: 'flow',
        generatedAt: Date.UTC(2026, 3, 1, 8),
        events: [
          {
            uid: 'flow-one',
            attendees: 1,
            attendeeNames: ['Ada Lovelace'],
            prep: [
              'Confirm with Ada Lovelace',
              'Review the agenda so you walk in knowing the point',
              'Note the one decision you need from this meeting',
              'Decide what you will offer to own afterwards',
            ],
          },
        ],
      },
    })
  })

  // Negative control: a malformed flow pick persists nothing and keeps any
  // previous working connection, exactly like a refused .ics pick.
  it('persists nothing for a malformed flow pick and keeps the old connection', async () => {
    const database = fresh()
    const first = validCalendar()
    setCalendarPath(database, first)
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-connect-badflow-'))
    directories.push(directory)
    const bad = join(directory, 'calendar_sync.json')
    writeFileSync(bad, '{not json')
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => bad),
      now: () => NOW,
    })

    await expect(api.pickFile()).rejects.toMatchObject({ code: 'no_events' })
    expect(getCalendarPath(database)).toBe(first)
  })

  it('clears the new file when the post-write view throws with no previous connection', async () => {
    const database = fresh()
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => validCalendar()),
      now: () => {
        throw new Error('clock failed')
      },
    })

    await expect(api.pickFile()).rejects.toThrow('clock failed')
    expect(getCalendarPath(database)).toBeNull()
  })
})
