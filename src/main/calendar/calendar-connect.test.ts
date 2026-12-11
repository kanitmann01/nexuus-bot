// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createCalendarConnectApi } from './calendar-connect'
import { getCalendarPath, setCalendarPath } from './calendar-store'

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

    const view = await api.pickFile()

    expect(getCalendarPath(database)).toBe(path)
    expect(view).toMatchObject({
      connected: true,
      path,
      events: [{ uid: 'connect-one', summary: 'Planning' }],
    })
  })

  it('writes nothing on a cancelled dialog and returns the prior view', async () => {
    const database = fresh()
    const path = validCalendar()
    setCalendarPath(database, path)
    const api = createCalendarConnectApi({
      database,
      pickFile: vi.fn(async () => null),
      now: () => NOW,
    })

    const view = await api.pickFile()

    expect(getCalendarPath(database)).toBe(path)
    expect(view).toMatchObject({ connected: true, path })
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
    })
    expect(getCalendarPath(database)).toBeNull()
  })

  it('stores the resolved absolute path, never the raw dialog string', async () => {
    const database = fresh()
    const path = validCalendar()
    const raw = join(path, '..', 'calendar.ics')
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
})
