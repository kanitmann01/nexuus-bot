// @vitest-environment node
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setCalendarPath } from '../calendar/calendar-store'
import { openDatabase } from '../database/database'
import { DATA_SOURCE_SETTING_KEY, setSetting } from '../database/settings-repository'
import { setSettingEntry } from '../settings/settings-store'
import { readWorkbookEvidence } from '../workbook/workbook-delta-service'
import { setWorkbookMapping } from '../workbook/workbook-mapping'
import { createPresentationEvidenceReader } from './presentation-evidence'
import { createPresentationService } from './presentation-service'

const now = Date.parse('2026-12-10T09:05:00Z')

it('reads only bounded mapped fields and current calendar occurrences, without snapshots or contact data', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-presentation-evidence-'))
  const db = openDatabase(directory)
  const workbook = join(directory, 'pipeline.csv')
  const calendar = join(directory, 'team-calendar.json')
  try {
    const read = createPresentationEvidenceReader({ database: db, workbookFolder: () => directory })
    expect((await read('workbook', now)).group.state).toBe('missing')
    expect((await read('calendar', now)).group.state).toBe('missing')
    writeFileSync(
      workbook,
      [
        'Deal,Region,Stage,Amount,Close,Other',
        ...Array.from({ length: 12 }, (_, index) =>
          [
            index === 0 ? '🪴'.repeat(90) : `Deal ${index}`,
            'West',
            'Review',
            '12500.05',
            '2027-01-10',
            'PRIVATE-SHEET-COLUMN',
          ].join(','),
        ),
        '',
      ].join('\n'),
    )
    setSetting(db, DATA_SOURCE_SETTING_KEY, directory)
    setWorkbookMapping(
      db,
      directory,
      {
        filePath: workbook,
        sheet: null,
        columns: {
          deal: 'Deal',
          region: 'Region',
          stage: 'Stage',
          amount: 'Amount',
          close: 'Close',
        },
      },
      new Date(now),
    )
    const evidence = await read('workbook', now)
    expect(evidence.group).toMatchObject({ state: 'ready', available: 12 })
    expect(evidence.group.items).toHaveLength(10)
    expect(evidence.group.items[0]).toMatchObject({
      fileName: 'pipeline.csv',
      locator: 'Record 1',
      excerpt: true,
      sample: false,
      details: { amount: '12500.05', region: 'West', stage: 'Review', close: '2027-01-10' },
    })
    expect(evidence.group.items[0]?.title).toMatch(/^\p{Extended_Pictographic}+…$/u)
    expect(JSON.stringify(evidence.group)).not.toContain('PRIVATE-SHEET-COLUMN')
    expect(JSON.stringify(evidence.group)).not.toContain(directory)
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM workbook_snapshots').get()).toEqual({
      n: 0,
    })
    expect(evidence.isCurrent()).toBe(true)
    appendFileSync(workbook, '\n')
    expect(evidence.isCurrent()).toBe(false)

    setCalendarPath(db, calendar)
    expect((await read('calendar', now)).group.state).toBe('unavailable')
    writeFileSync(calendar, 'not a calendar')
    expect((await read('calendar', now)).group.state).toBe('unavailable')
    writeFileSync(
      calendar,
      JSON.stringify({
        generatedAt: new Date(now).toISOString(),
        events: [
          {
            id: 'expired',
            subject: 'Past review',
            start: new Date(now - 7_200_000).toISOString(),
            end: new Date(now - 3_600_000).toISOString(),
          },
        ],
      }),
    )
    expect((await read('calendar', now)).group.state).toBe('empty')
    writeFileSync(
      calendar,
      JSON.stringify({
        generatedAt: new Date(now).toISOString(),
        events: [
          {
            id: 'PRIVATE-CALENDAR-UID',
            subject: 'Review the rollout',
            start: new Date(now + 3_600_000).toISOString(),
            end: new Date(now + 7_200_000).toISOString(),
            requiredAttendees: 'PRIVATE-ATTENDEE',
            location: 'PRIVATE-LOCATION',
          },
        ],
      }),
    )
    const schedule = await read('calendar', now)
    expect(schedule.group.items[0]).toMatchObject({
      title: 'Review the rollout',
      fileName: 'team-calendar.json',
      details: { type: 'calendar' },
    })
    expect(JSON.stringify(schedule.group)).not.toContain('PRIVATE-')
    expect(JSON.stringify(schedule.group)).not.toContain(directory)
    expect(schedule.isCurrent()).toBe(true)
    setCalendarPath(db, join(directory, 'elsewhere.ics'))
    expect(schedule.isCurrent()).toBe(false)
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('marks a remaining sample calendar even when the active workbook is real', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-presentation-mixed-'))
  const db = openDatabase(directory)
  try {
    const calendar = join(directory, 'sample-calendar.json')
    setSetting(db, 'sample_data', '1')
    setSetting(db, 'sample_source_path', directory)
    setSetting(db, DATA_SOURCE_SETTING_KEY, join(directory, 'other-folder'))
    setCalendarPath(db, calendar)
    writeFileSync(
      calendar,
      JSON.stringify({
        generatedAt: new Date(now).toISOString(),
        events: [
          {
            id: 'fixture',
            subject: 'Review',
            start: new Date(now + 60_000).toISOString(),
            end: new Date(now + 120_000).toISOString(),
          },
        ],
      }),
    )
    const read = createPresentationEvidenceReader({
      database: db,
      workbookFolder: () => join(directory, 'other-folder'),
    })
    const result = await read('calendar', now)
    expect(result.group.items[0]).toMatchObject({ sample: true })
    setSetting(db, 'sample_data', '0')
    expect(result.isCurrent()).toBe(false)
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([null, '0', 'damaged'])(
  'does not expose demo rows with a missing or conflicting marker (%s)',
  async (flag) => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-presentation-provenance-'))
    const db = openDatabase(dir)
    try {
      const path = join(dir, 'sample-calendar.json')
      writeFileSync(
        path,
        JSON.stringify({
          generatedAt: new Date(now).toISOString(),
          events: [
            {
              id: 'fixture',
              subject: 'Demo-only',
              start: new Date(now + 60_000).toISOString(),
              end: new Date(now + 120_000).toISOString(),
            },
          ],
        }),
      )
      writeFileSync(
        join(dir, 'workbook.csv'),
        'id,text,amount_cents,updated_at\n1,Demo deal,1200,2026-12-10T07:00:00Z\n',
      )
      setCalendarPath(db, path)
      setSetting(db, 'sample_source_path', dir)
      if (flag !== null) setSetting(db, 'sample_data', flag)
      const read = createPresentationEvidenceReader({ database: db, workbookFolder: () => dir })
      for (const kind of ['calendar', 'workbook'] as const) {
        expect((await read(kind, now)).group).toMatchObject({ state: 'unavailable', items: [] })
      }
      setSetting(db, 'sample_data', '1')
      setSetting(db, 'sample_source_path', 'not-an-absolute-folder')
      expect((await read('calendar', now)).group.items).toEqual([])
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

it('never labels the reserved generated calendar as live, but respects an unrelated same-name file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-presentation-reserved-'))
  const db = openDatabase(dir)
  try {
    const generated = join(dir, 'sample-desk')
    mkdirSync(generated)
    const read = createPresentationEvidenceReader({ database: db, workbookFolder: () => dir })
    for (const folder of [generated, dir]) {
      const path = join(folder, 'sample-calendar.json')
      writeFileSync(
        path,
        JSON.stringify({
          generatedAt: new Date(now).toISOString(),
          events: [
            {
              id: 'event',
              subject: 'Monthly review',
              start: new Date(now + 60_000).toISOString(),
              end: new Date(now + 120_000).toISOString(),
            },
          ],
        }),
      )
      setCalendarPath(db, path)
      expect((await read('calendar', now)).group.items[0]?.sample).toBe(folder === generated)
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps exact legacy values and refuses a changed source and an empty workbook', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-presentation-legacy-'))
  const db = openDatabase(directory)
  try {
    const file = join(directory, 'workbook.csv')
    const header = 'id,text,amount_cents,updated_at\n'
    writeFileSync(file, header)
    const read = createPresentationEvidenceReader({ database: db, workbookFolder: () => directory })
    expect((await read('workbook', now)).group.state).toBe('empty')
    writeFileSync(
      file,
      `${header}quarterly-review,Recorded renewal,-12345678901234567890123,2026-12-10T09:05:00Z\n`,
    )
    const result = await read('workbook', now)
    expect(result.group.items[0]).toMatchObject({
      title: 'Recorded renewal',
      locator: 'Record 1 · quarterly-review',
      details: { type: 'workbook', amount: '-123456789012345678901.23' },
    })
    setSetting(db, DATA_SOURCE_SETTING_KEY, join(directory, 'replacement-folder'))
    expect(result.isCurrent()).toBe(false)
    expect((await read('workbook', now)).group.state).toBe('unavailable')
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('does not touch a paused workbook and requires a new selection after a pause/resume', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-presentation-paused-'))
  const db = openDatabase(directory)
  const path = join(directory, 'workbook.csv')
  try {
    const read = createPresentationEvidenceReader({ database: db, workbookFolder: () => directory })
    setSettingEntry(db, 'workbook_paused', true)
    // The paused result precedes even a missing-file classification.
    await expect(readWorkbookEvidence(db, directory, 4)).rejects.toThrow(/reading is paused/)
    expect((await read('workbook', now)).group).toMatchObject({ state: 'paused', items: [] })
    expect((await read('calendar', now)).group.state).toBe('missing')
    writeFileSync(
      path,
      'id,text,amount_cents,updated_at\nrow-1,Visible on resume,5000,2026-12-10T09:05:00Z\n',
    )
    setSettingEntry(db, 'workbook_paused', false)
    const ready = await read('workbook', now)
    expect(ready.group.items[0]?.title).toBe('Visible on resume')
    expect(ready.isCurrent()).toBe(true)
    setSettingEntry(db, 'workbook_paused', true)
    expect(ready.isCurrent()).toBe(false)
    setSettingEntry(db, 'workbook_paused', false)
    expect(ready.isCurrent()).toBe(false)
    expect((await read('workbook', now)).isCurrent()).toBe(true)
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each(['pause', 'pause-resume', 'change calendar'] as const)(
  'never returns rows invalidated while the other source is still pending: %s',
  async (change) => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-presentation-race-'))
    const db = openDatabase(directory)
    try {
      const calendarPath = join(directory, 'calendar.ics')
      writeFileSync(
        calendarPath,
        [
          'BEGIN:VCALENDAR',
          'BEGIN:VEVENT',
          'UID:private-id',
          'SUMMARY:Private calendar title',
          'DTSTART:20261210T100000Z',
          'DTEND:20261210T110000Z',
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n'),
      )
      setCalendarPath(db, calendarPath)
      writeFileSync(
        join(directory, 'workbook.csv'),
        [
          'id,text,amount_cents,updated_at',
          'deal-1,Private deal title,98765,2026-12-10T07:00:00Z',
          '',
        ].join('\n'),
      )
      const read = createPresentationEvidenceReader({
        database: db,
        workbookFolder: () => directory,
      })
      const early = change === 'change calendar' ? 'calendar' : 'workbook'
      const first = read(early, now)
      const renderPdf = vi.fn()
      const pickDestination = vi.fn()
      const writePdf = vi.fn()
      const recorder = vi.fn()
      const service = createPresentationService({
        read: async (kind, at) => {
          if (kind === early) return first
          await first
          // The other reader must not return until the first source is revoked.
          if (change === 'change calendar') setCalendarPath(db, join(directory, 'other.ics'))
          else {
            setSettingEntry(db, 'workbook_paused', true)
            if (change === 'pause-resume') setSettingEntry(db, 'workbook_paused', false)
          }
          return read(kind, at)
        },
        renderPdf,
        pickDestination,
        writePdf,
        activity: { record: recorder },
        now: () => now,
      })
      const loaded = await service.load(1, { kinds: ['workbook', 'calendar'] })
      expect((await first).group.items).toHaveLength(1)
      expect((await first).isCurrent()).toBe(false)
      expect(loaded).toMatchObject({ ok: false, error: { code: 'PRESENTATION_STALE' } })
      expect(JSON.stringify([loaded, recorder.mock.calls])).not.toContain('Private')
      expect(renderPdf).not.toHaveBeenCalled()
      expect(pickDestination).not.toHaveBeenCalled()
      expect(writePdf).not.toHaveBeenCalled()
    } finally {
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)
