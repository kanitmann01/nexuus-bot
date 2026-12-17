// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MailStatus } from '../../shared/mail'
import { emptyMailStatus } from '../../shared/mail'
import type { ActivityEventInput, ActivityRecorder } from '../activity/activity-store'
import { type CalendarDocument, CalendarFileError } from '../calendar/calendar-file'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { setSettingEntry } from '../settings/settings-store'
import {
  chooseWorkbookFile,
  resolveWorkbookSource,
  saveWorkbookMapping,
  WorkbookDeltaError,
} from '../workbook/workbook-delta-service'
import {
  CALENDAR_POLL_INTERVAL_MS,
  CALENDAR_STALE_MS,
  SourceWatch,
  type SourceWatchOptions,
  WORKBOOK_POLL_INTERVAL_MS,
} from './source-watch'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const fresh = (): { database: DatabaseHandle; dir: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-source-watch-'))
  directories.push(dir)
  const database = openDatabase(join(dir, 'app'))
  handles.push(database)
  return { database, dir }
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

const mailWatching = (checkedAt: number): MailStatus => ({
  state: 'watching',
  folder: 'C:\\mail\\flow',
  checkedAt,
  messages: 2,
  unparsed: 0,
  filed: 1,
  lastError: '',
})

const calendarDoc = (generatedAt: number | null, summary = 'Planning'): CalendarDocument => ({
  generatedAt,
  sourceKind: 'flow',
  events: [
    {
      uid: 'evt-1',
      summary,
      startsAt: generatedAt ?? 10_000,
      endsAt: null,
      location: null,
      allDay: false,
      attendees: 0,
      attendeeNames: [],
    },
  ],
})

interface Harness {
  watch: SourceWatch
  events: ActivityEventInput[]
  changed: number[]
  timers: Map<number, { fn: () => void; ms: number }>
  cleared: unknown[]
  setNow: (value: number) => void
}

const makeWatch = (
  overrides: Partial<ConstructorParameters<typeof SourceWatch>[0]> = {},
  seedNow = 1_000_000,
): Harness => {
  const { database, dir } = fresh()
  let now = seedNow
  const events: ActivityEventInput[] = []
  const activity: ActivityRecorder = {
    record: (event) => {
      events.push(event)
    },
  }
  const changed: number[] = []
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let nextTimer = 1
  const watch = new SourceWatch({
    database,
    dataSourcePath: () => dir,
    mailStatus: () => mailWatching(now),
    pollMail: async () => {},
    tempDir: join(dir, 'shadow'),
    clock: () => now,
    activity,
    onChanged: () => {
      changed.push(now)
    },
    setTimer: (fn, ms) => {
      const id = nextTimer++
      timers.set(id, { fn, ms })
      return id as never
    },
    clearTimer: (handle) => {
      timers.delete(handle as never)
    },
    calendarPath: () => null,
    resolveWorkbook: () => null,
    statWorkbook: async () => ({ mtimeMs: now - 5_000, size: 100 }),
    readCalendar: async () => calendarDoc(now),
    ...overrides,
  })
  return {
    watch,
    events,
    changed,
    timers,
    cleared: [],
    setNow: (value) => {
      now = value
    },
  }
}

const byId = (watch: SourceWatch, id: string) => {
  const entry = watch.snapshot().sources.find((source) => source.id === id)
  if (!entry) throw new Error(`missing row ${id}`)
  return entry
}

const workbookOk: Pick<
  SourceWatchOptions,
  'resolveWorkbook' | 'shadowCopy' | 'readBytes' | 'countWorkbookRows'
> = {
  resolveWorkbook: () => ({
    name: 'workbook.csv',
    path: '/data/workbook.csv',
    mapping: null,
  }),
  shadowCopy: (async (
    _source: string,
    _tempDir: string,
    use: (copyPath: string) => Promise<unknown>,
  ) => use('/shadow/copy.csv')) as SourceWatchOptions['shadowCopy'],
  readBytes: async () => Buffer.from('id,text,amount_cents,updated_at'),
  countWorkbookRows: async () => 3,
}

describe('source watch intervals and lifecycle', () => {
  it('does not resolve or read paused workbooks until a new explicit permission', async () => {
    const { database } = fresh()
    let resolutions = 0
    const { watch } = makeWatch({
      ...workbookOk,
      database,
      resolveWorkbook: () => {
        resolutions++
        return workbookOk.resolveWorkbook?.() ?? null
      },
    })
    setSettingEntry(database, 'workbook_paused', true)
    watch.start()
    await flush()
    expect(resolutions).toBe(0)
    expect(byId(watch, 'workbook')).toMatchObject({ state: 'paused', lastReadAt: null })
    setSettingEntry(database, 'workbook_paused', false)
    expect(byId(watch, 'workbook')).toMatchObject({ state: 'never-read', lastReadAt: null })
    await watch.resume()
    expect(resolutions).toBeGreaterThan(0)
    expect(byId(watch, 'workbook').state).toBe('fresh')
    watch.stop()
  })
  it('polls every source at startup and registers the agreed intervals', async () => {
    const reads = { workbook: 0, calendar: 0, mail: 0 }
    const harness = makeWatch({
      ...workbookOk,
      countWorkbookRows: async () => {
        reads.workbook++
        return 3
      },
      calendarPath: () => 'C:\\cal\\calendar.json',
      readCalendar: async () => {
        reads.calendar++
        return calendarDoc(999_000)
      },
      pollMail: async () => {
        reads.mail++
      },
    })
    harness.watch.start()
    await flush()
    expect(reads).toEqual({ workbook: 1, calendar: 1, mail: 1 })
    expect([...harness.timers.values()].map((timer) => timer.ms).toSorted((a, b) => a - b)).toEqual(
      [900_000, 900_000, WORKBOOK_POLL_INTERVAL_MS],
    )
    expect(WORKBOOK_POLL_INTERVAL_MS).toBe(3_600_000)
    expect(CALENDAR_POLL_INTERVAL_MS).toBe(900_000)
    expect(byId(harness.watch, 'workbook').state).toBe('fresh')
    expect(byId(harness.watch, 'calendar').state).toBe('fresh')
    harness.watch.stop()
    expect(harness.timers.size).toBe(0)
  })

  it('reports stale with the last read time from resume until the poll completes', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    let defer = false
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\calendar.json',
      readCalendar: async () => {
        if (defer)
          await new Promise<void>((resolve) => {
            gate.release = resolve
          })
        return calendarDoc(999_000)
      },
    })
    await harness.watch.pollSource('calendar')
    expect(byId(harness.watch, 'calendar').state).toBe('fresh')
    defer = true
    const resuming = harness.watch.resume()
    // Synchronously after resume: stale, with the last read time kept.
    const during = byId(harness.watch, 'calendar')
    expect(during.state).toBe('stale')
    expect(during.lastReadAt).toBe(1_000_000)
    expect(during.note).toContain('resume')
    gate.release?.()
    await resuming
    expect(byId(harness.watch, 'calendar').state).toBe('fresh')
  })

  it('skips an interval tick while a poll is running and never queues it', async () => {
    let calls = 0
    const gate: { release: (() => void) | null } = { release: null }
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\calendar.json',
      readCalendar: async () => {
        calls++
        await new Promise<void>((resolve) => {
          gate.release = resolve
        })
        return calendarDoc(999_000)
      },
    })
    harness.watch.start()
    const timer = [...harness.timers.values()].find((entry) => entry.ms === 900_000)
    // Startup poll is running (calendar is the second 900s source; mail also
    // ticks, so fire every timer): extra ticks must not start another read.
    for (const entry of harness.timers.values()) entry.fn()
    timer?.fn()
    expect(calls).toBe(1)
    gate.release?.()
    await flush()
    harness.watch.stop()
  })

  it('shares one running poll between concurrent Read now calls', async () => {
    let calls = 0
    const gate: { release: (() => void) | null } = { release: null }
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\calendar.json',
      readCalendar: async () => {
        calls++
        await new Promise<void>((resolve) => {
          gate.release = resolve
        })
        return calendarDoc(999_000)
      },
    })
    const first = harness.watch.pollSource('calendar')
    const second = harness.watch.pollSource('calendar')
    expect(second).toBe(first)
    gate.release?.()
    await first
    expect(calls).toBe(1)
  })

  it('pollAll joins a poll already running instead of starting a second', async () => {
    let calls = 0
    const gate: { release: (() => void) | null } = { release: null }
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\calendar.json',
      readCalendar: async () => {
        calls++
        await new Promise<void>((resolve) => {
          gate.release = resolve
        })
        return calendarDoc(999_000)
      },
    })
    const single = harness.watch.pollSource('calendar')
    const all = harness.watch.pollAll()
    expect(calls).toBe(1)
    gate.release?.()
    const rows = await all
    await single
    expect(rows).toHaveLength(3)
    expect(rows.find((row) => row.id === 'calendar')?.state).toBe('fresh')
    expect(calls).toBe(1)
  })

  it('fires onChanged only when a state bucket changes', async () => {
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\calendar.json',
      readCalendar: async () => calendarDoc(999_000),
    })
    await harness.watch.pollSource('calendar')
    const afterFirst = harness.changed.length
    expect(afterFirst).toBeGreaterThan(0)
    await harness.watch.pollSource('calendar')
    await harness.watch.pollSource('calendar')
    expect(harness.changed.length).toBe(afterFirst)
  })
})

describe('workbook freshness', () => {
  it('reads a real CSV through a shadow copy and recovers after a lock', async () => {
    const { database, dir } = fresh()
    const sentinel = 'CELL-SENTINEL-9173'
    writeFileSync(
      join(dir, 'workbook.csv'),
      `id,text,amount_cents,updated_at\ninv-1,${sentinel},100,2026-03-01T00:00:00Z\n`,
    )
    const events: ActivityEventInput[] = []
    let now = 2_000_000
    let locked = false
    const watch = new SourceWatch({
      database,
      dataSourcePath: () => dir,
      mailStatus: () => emptyMailStatus(),
      pollMail: async () => {},
      tempDir: join(dir, 'shadow'),
      clock: () => now,
      activity: {
        record: (event) => {
          events.push(event)
        },
      },
      calendarPath: () => null,
      shadowCopy: async (source, tempDir, use, deps) => {
        const { withShadowCopy } = await import('./workbook-shadow')
        return withShadowCopy(
          source,
          tempDir,
          use,
          locked
            ? {
                sleep: async () => {},
                copyFn: () => {
                  throw Object.assign(new Error('locked'), { code: 'EBUSY' })
                },
                ...deps,
              }
            : deps,
        )
      },
    })
    const freshRow = await watch.pollSource('workbook')
    expect(freshRow.state).toBe('fresh')
    expect(freshRow.fileName).toBe('workbook.csv')
    expect(freshRow.lastReadAt).toBe(now)
    // The shadow copy is gone and the live file still holds the sentinel.
    expect(readdirSync(join(dir, 'shadow'))).toEqual([])
    expect(JSON.stringify(watch.snapshot())).not.toContain(sentinel)
    expect(JSON.stringify(events)).not.toContain(sentinel)
    expect(events.at(-1)).toMatchObject({ kind: 'File', target: 'workbook.csv', status: 'fresh' })
    expect(events.at(-1)?.detailCode).toBe('rows=1')

    locked = true
    now += 60_000
    const lockedRow = await watch.pollSource('workbook')
    expect(lockedRow.state).toBe('locked')
    expect(lockedRow.lastReadAt).toBe(2_000_000)
    expect(lockedRow.note).toContain('last good')

    locked = false
    now += 60_000
    const recovered = await watch.pollSource('workbook')
    expect(recovered.state).toBe('fresh')
    expect(recovered.lastReadAt).toBe(now)
  })

  it('maps malformed to unreadable and missing-after-success to stale waiting', async () => {
    let resolved: ReturnType<NonNullable<SourceWatchOptions['resolveWorkbook']>> =
      workbookOk.resolveWorkbook?.() ?? null
    let failWith: Error | null = null
    const harness = makeWatch({
      ...workbookOk,
      resolveWorkbook: () => resolved,
      countWorkbookRows: async () => {
        if (failWith) throw failWith
        return 3
      },
    })
    await harness.watch.pollSource('workbook')
    expect(byId(harness.watch, 'workbook').state).toBe('fresh')

    failWith = new WorkbookDeltaError('invalid_csv', 'Workbook workbook.csv is invalid.')
    const unreadable = await harness.watch.pollSource('workbook')
    expect(unreadable.state).toBe('unreadable')

    failWith = null
    await harness.watch.pollSource('workbook')
    resolved = null
    const waiting = await harness.watch.pollSource('workbook')
    expect(waiting.state).toBe('stale')
    expect(waiting.note).toContain('Waiting')
    expect(waiting.fileName).toBe('workbook.csv')
  })

  it('resolves a picker-chosen mapped workbook exactly as the delta read does', async () => {
    const { database, dir } = fresh()
    const salesPath = join(dir, 'sales.csv')
    writeFileSync(
      salesPath,
      [
        'Deal,Region,Stage,Amount,Close date',
        'Acme,EU,Won,1200,2026-03-01',
        'Beta,US,Lost,300,2026-03-02',
        '',
      ].join('\n'),
    )
    chooseWorkbookFile({ db: database, dataSourcePath: dir, filePath: salesPath, now: 1_000_000 })
    const saved = await saveWorkbookMapping({
      db: database,
      dataSourcePath: dir,
      mapping: {
        fileName: 'sales.csv',
        sheet: null,
        columns: {
          deal: 'Deal',
          region: 'Region',
          stage: 'Stage',
          amount: 'Amount',
          close: 'Close date',
        },
      },
      now: 1_000_000,
    })
    expect(saved).toEqual({ ok: true })
    const events: ActivityEventInput[] = []
    const watch = new SourceWatch({
      database,
      dataSourcePath: () => dir,
      mailStatus: () => emptyMailStatus(),
      pollMail: async () => {},
      tempDir: join(dir, 'shadow'),
      clock: () => 2_000_000,
      activity: {
        record: (event) => {
          events.push(event)
        },
      },
      calendarPath: () => null,
    })
    const row = await watch.pollSource('workbook')
    expect(row.state).toBe('fresh')
    expect(row.fileName).toBe('sales.csv')
    expect(events.at(-1)?.detailCode).toBe('rows=2')
    expect(readdirSync(join(dir, 'shadow'))).toEqual([])
  })

  it('ignores a picked-but-unmapped file exactly as the brief read does', async () => {
    const { database, dir } = fresh()
    const picked = join(dir, 'sales.csv')
    writeFileSync(picked, 'Deal,Region\nAcme,EU\n')
    writeFileSync(
      join(dir, 'workbook.csv'),
      'id,text,amount_cents,updated_at\ninv-1,Keep,100,2026-03-01T00:00:00Z\n',
    )
    // Picked for this folder but never mapped (columns stay null): the brief
    // legacy read falls back to workbook.csv, and the watcher resolver must
    // name the same file through the shared isMapped rule.
    chooseWorkbookFile({ db: database, dataSourcePath: dir, filePath: picked, now: 1_000_000 })
    expect(resolveWorkbookSource(database, dir)?.name).toBe('workbook.csv')

    const events: ActivityEventInput[] = []
    const watch = new SourceWatch({
      database,
      dataSourcePath: () => dir,
      mailStatus: () => emptyMailStatus(),
      pollMail: async () => {},
      tempDir: join(dir, 'shadow'),
      clock: () => 2_000_000,
      activity: {
        record: (event) => {
          events.push(event)
        },
      },
      calendarPath: () => null,
    })
    const row = await watch.pollSource('workbook')
    expect(row.state).toBe('fresh')
    expect(row.fileName).toBe('workbook.csv')
    expect(events.at(-1)?.detailCode).toBe('rows=1')
  })

  it('first-ever locked poll reports Locked with no read times and no kept-reading claim', async () => {
    const harness = makeWatch({
      ...workbookOk,
      shadowCopy: async () => {
        throw Object.assign(new Error('locked'), { code: 'EPERM' })
      },
    })
    const row = await harness.watch.pollSource('workbook')
    expect(row.state).toBe('locked')
    expect(row.lastReadAt).toBeNull()
    expect(row.sourceAt).toBeNull()
    expect(row.note).toBe('Locked in another app.')
  })

  it('reports missing on a first look with no file and no prior success', async () => {
    const harness = makeWatch()
    const row = await harness.watch.pollSource('workbook')
    expect(row.state).toBe('missing')
  })
})

describe('calendar freshness', () => {
  it('reads the chosen file and reports its generatedAt as source time', async () => {
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\flow.json',
      readCalendar: async () => calendarDoc(900_000),
    })
    const row = await harness.watch.pollSource('calendar')
    expect(row.state).toBe('fresh')
    expect(row.sourceAt).toBe(900_000)
    expect(row.fileName).toBe('flow.json')
  })

  it('keeps the last good calendar on transient missing and mid-sync unreadable', async () => {
    let mode: 'ok' | 'missing' | 'partial' = 'ok'
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\flow.json',
      readCalendar: async () => {
        if (mode === 'missing') throw new CalendarFileError('file_missing', 'gone')
        if (mode === 'partial') throw new CalendarFileError('unreadable', 'partial')
        return calendarDoc(999_000, 'EVENT-SENTINEL-5511')
      },
    })
    await harness.watch.pollSource('calendar')
    expect(byId(harness.watch, 'calendar').state).toBe('fresh')
    harness.setNow(1_100_000)
    mode = 'missing'
    const missing = await harness.watch.pollSource('calendar')
    expect(missing.state).toBe('stale')
    expect(missing.note).toContain('Waiting for sync')
    expect(missing.lastReadAt).toBe(1_000_000)
    mode = 'partial'
    const partial = await harness.watch.pollSource('calendar')
    expect(partial.state).toBe('stale')
    expect(partial.note).toContain('Waiting for sync')
    mode = 'ok'
    const back = await harness.watch.pollSource('calendar')
    expect(back.state).toBe('fresh')
    // Negative control: the event summary never reaches status or the trail.
    expect(JSON.stringify(harness.watch.snapshot())).not.toContain('EVENT-SENTINEL-5511')
    expect(JSON.stringify(harness.events)).not.toContain('EVENT-SENTINEL-5511')
  })

  // Real-path classification: these polls run the production validated
  // reader against real files (no readCalendar seam), so structural versus
  // transient is decided by the same errors production raises.
  describe('real calendar files', () => {
    const flowJson = (generatedAt: number, subject = 'Planning'): string =>
      JSON.stringify({
        generatedAt: new Date(generatedAt).toISOString(),
        events: [
          {
            subject,
            start: new Date(1_060_000).toISOString(),
            end: new Date(1_120_000).toISOString(),
          },
        ],
      })

    const realWatch = (): { harness: Harness; calendarFile: string } => {
      const { dir } = fresh()
      const calendarFile = join(dir, 'flow.json')
      writeFileSync(calendarFile, flowJson(999_000))
      const harness = makeWatch({
        calendarPath: () => calendarFile,
        readCalendar: undefined,
      })
      return { harness, calendarFile }
    }

    it('zero-byte after a good read is unreadable and does not overwrite last-good', async () => {
      const { harness, calendarFile } = realWatch()
      const good = await harness.watch.pollSource('calendar')
      expect(good.state).toBe('fresh')
      expect(good.lastReadAt).toBe(1_000_000)

      harness.setNow(1_100_000)
      writeFileSync(calendarFile, '')
      const zero = await harness.watch.pollSource('calendar')
      expect(zero.state).toBe('unreadable')
      expect(zero.note).toBe('The calendar file could not be read.')
      expect(zero.lastReadAt).toBe(1_000_000)
      expect(harness.events.at(-1)?.detailCode).toBe('error=malformed')

      // Proof the malformed read did not overwrite last-good: a truncated
      // (transient) read now reports stale waiting with the original times.
      writeFileSync(
        calendarFile,
        '{"generatedAt":"1970-01-01T00:00:00Z","events":[{"subject":"trun',
      )
      const truncated = await harness.watch.pollSource('calendar')
      expect(truncated.state).toBe('stale')
      expect(truncated.note).toContain('Waiting for sync')
      expect(truncated.lastReadAt).toBe(1_000_000)
      expect(truncated.sourceAt).toBe(999_000)

      writeFileSync(calendarFile, flowJson(1_090_000))
      const back = await harness.watch.pollSource('calendar')
      expect(back.state).toBe('fresh')
      expect(back.sourceAt).toBe(1_090_000)
    })

    it('wrong-shape flow JSON after a good read is unreadable, not stale', async () => {
      const { harness, calendarFile } = realWatch()
      await harness.watch.pollSource('calendar')
      writeFileSync(calendarFile, JSON.stringify({ events: 'nope' }))
      const row = await harness.watch.pollSource('calendar')
      expect(row.state).toBe('unreadable')
      expect(harness.events.at(-1)?.detailCode).toBe('error=malformed')
    })

    it('non-calendar text after a good read is unreadable, not fresh zero events', async () => {
      const { harness, calendarFile } = realWatch()
      await harness.watch.pollSource('calendar')
      writeFileSync(calendarFile, 'hello, this is not a calendar at all\n')
      const row = await harness.watch.pollSource('calendar')
      expect(row.state).toBe('unreadable')
      expect(harness.events.at(-1)?.detailCode).toBe('error=malformed')
    })

    it('VCALENDAR with no VEVENT after a good read is unreadable', async () => {
      const { harness, calendarFile } = realWatch()
      await harness.watch.pollSource('calendar')
      writeFileSync(
        calendarFile,
        'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//y//EN\r\nEND:VCALENDAR\r\n',
      )
      const row = await harness.watch.pollSource('calendar')
      expect(row.state).toBe('unreadable')
      expect(harness.events.at(-1)?.detailCode).toBe('error=malformed')
    })

    it('truncated flow JSON (mid-sync) after a good read is stale waiting, last-good kept', async () => {
      const { harness, calendarFile } = realWatch()
      await harness.watch.pollSource('calendar')
      harness.setNow(1_200_000)
      writeFileSync(calendarFile, '{"generatedAt":"1970-01-01T00:19:00.000Z","events":[{"subject":')
      const row = await harness.watch.pollSource('calendar')
      expect(row.state).toBe('stale')
      expect(row.note).toContain('Waiting for sync')
      expect(row.lastReadAt).toBe(1_000_000)
      expect(row.sourceAt).toBe(999_000)
      expect(harness.events.at(-1)?.detailCode).toBe('error=unreadable')
    })

    it('a structurally valid ICS whose events are all past reads fresh with zero events', async () => {
      const { harness, calendarFile } = realWatch()
      writeFileSync(
        calendarFile,
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'BEGIN:VEVENT',
          'UID:past-1',
          'SUMMARY:Long gone',
          'DTSTART:19700101T000000Z',
          'DTEND:19700101T000100Z',
          'END:VEVENT',
          'END:VCALENDAR',
          '',
        ].join('\r\n'),
      )
      const row = await harness.watch.pollSource('calendar')
      expect(row.state).toBe('fresh')
      expect(harness.events.at(-1)?.detailCode).toBe('events=0')
    })

    it('missing real file after a good read is stale waiting', async () => {
      const { harness, calendarFile } = realWatch()
      await harness.watch.pollSource('calendar')
      rmSync(calendarFile)
      const row = await harness.watch.pollSource('calendar')
      expect(row.state).toBe('stale')
      expect(row.note).toContain('Waiting for sync')
    })
  })

  it('reports stale when generatedAt is older than six hours', async () => {
    const now = 10_000_000
    const harness = makeWatch(
      {
        calendarPath: () => 'C:\\cal\\flow.json',
        readCalendar: async () => calendarDoc(now - CALENDAR_STALE_MS - 1),
      },
      now,
    )
    const row = await harness.watch.pollSource('calendar')
    expect(row.state).toBe('stale')
    expect(row.note).toContain('6 hours')
  })

  it('uses the last good read time for an .ics with no DTSTAMP', async () => {
    let summary = 'One'
    const harness = makeWatch({
      calendarPath: () => 'C:\\cal\\calendar.ics',
      readCalendar: async () => calendarDoc(null, summary),
    })
    const first = await harness.watch.pollSource('calendar')
    expect(first.sourceAt).toBe(1_000_000)
    harness.setNow(1_000_000 + CALENDAR_STALE_MS + 60_000)
    const same = await harness.watch.pollSource('calendar')
    expect(same.state).toBe('stale')
    expect(same.sourceAt).toBe(1_000_000)
    summary = 'Changed'
    const changed = await harness.watch.pollSource('calendar')
    expect(changed.state).toBe('fresh')
    expect(changed.sourceAt).toBe(1_000_000 + CALENDAR_STALE_MS + 60_000)
  })
})

describe('last-good keyed by resolved path', () => {
  it('switching the data folder to an empty one drops the old workbook good', async () => {
    const { database, dir } = fresh()
    const folderB = join(dir, 'other-folder')
    writeFileSync(
      join(dir, 'workbook.csv'),
      'id,text,amount_cents,updated_at\ninv-1,Keep,100,2026-03-01T00:00:00Z\n',
    )
    let folder = dir
    const events: ActivityEventInput[] = []
    const watch = new SourceWatch({
      database,
      dataSourcePath: () => folder,
      mailStatus: () => emptyMailStatus(),
      pollMail: async () => {},
      tempDir: join(dir, 'shadow'),
      clock: () => 2_000_000,
      activity: {
        record: (event) => {
          events.push(event)
        },
      },
      calendarPath: () => null,
    })
    const good = await watch.pollSource('workbook')
    expect(good.state).toBe('fresh')

    folder = folderB
    const row = await watch.pollSource('workbook')
    expect(row.state).toBe('missing')
    expect(row.fileName).toBeNull()
    expect(row.sourceAt).toBeNull()
    expect(row.lastReadAt).toBeNull()
  })

  it('locked after a folder switch carries no times from the old folder', async () => {
    const { database, dir } = fresh()
    const folderB = join(dir, 'locked-folder')
    writeFileSync(
      join(dir, 'workbook.csv'),
      'id,text,amount_cents,updated_at\ninv-1,Keep,100,2026-03-01T00:00:00Z\n',
    )
    const { mkdirSync } = await import('node:fs')
    mkdirSync(folderB, { recursive: true })
    writeFileSync(
      join(folderB, 'workbook.csv'),
      'id,text,amount_cents,updated_at\ninv-2,Other,100,2026-03-01T00:00:00Z\n',
    )
    let folder = dir
    let locked = false
    const watch = new SourceWatch({
      database,
      dataSourcePath: () => folder,
      mailStatus: () => emptyMailStatus(),
      pollMail: async () => {},
      tempDir: join(dir, 'shadow'),
      clock: () => 2_000_000,
      calendarPath: () => null,
      shadowCopy: async (source, tempDir, use, deps) => {
        const { withShadowCopy } = await import('./workbook-shadow')
        return withShadowCopy(
          source,
          tempDir,
          use,
          locked
            ? {
                sleep: async () => {},
                copyFn: () => {
                  throw Object.assign(new Error('locked'), { code: 'EBUSY' })
                },
                ...deps,
              }
            : deps,
        )
      },
    })
    await watch.pollSource('workbook')
    expect(byId(watch, 'workbook').state).toBe('fresh')
    folder = folderB
    locked = true
    const row = await watch.pollSource('workbook')
    expect(row.state).toBe('locked')
    expect(row.fileName).toBe('workbook.csv')
    expect(row.lastReadAt).toBeNull()
    expect(row.sourceAt).toBeNull()
    expect(row.note).toBe('Locked in another app.')
  })

  it('picking a new missing calendar file drops the old calendar good', async () => {
    const { dir } = fresh()
    const first = join(dir, 'first.json')
    const second = join(dir, 'second.json')
    writeFileSync(
      first,
      JSON.stringify({
        generatedAt: new Date(999_000).toISOString(),
        events: [
          {
            subject: 'Planning',
            start: new Date(1_060_000).toISOString(),
            end: new Date(1_120_000).toISOString(),
          },
        ],
      }),
    )
    let chosen: string | null = first
    const harness = makeWatch({
      calendarPath: () => chosen,
      readCalendar: undefined,
    })
    const good = await harness.watch.pollSource('calendar')
    expect(good.state).toBe('fresh')

    chosen = second
    const row = await harness.watch.pollSource('calendar')
    expect(row.state).toBe('missing')
    expect(row.fileName).toBe('second.json')
    expect(row.lastReadAt).toBeNull()
    expect(row.sourceAt).toBeNull()
  })

  it('sweeps orphan shadow copies at startup and leaves other files alone', async () => {
    const { dir } = fresh()
    const shadowDir = join(dir, 'shadow')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(shadowDir, { recursive: true })
    writeFileSync(join(shadowDir, 'workbook-shadow-orphan-1'), 'stale copy')
    writeFileSync(join(shadowDir, 'keep-me.txt'), 'not ours')
    const sweepBox: { swept: string | null } = { swept: null }
    const harness = makeWatch({
      sweepShadow: (tempDir) => {
        sweepBox.swept = tempDir
      },
    })
    harness.watch.start()
    expect(sweepBox.swept === null ? null : sweepBox.swept.endsWith('shadow')).toBe(true)
    harness.watch.stop()

    const { sweepShadowTempDir } = await import('./workbook-shadow')
    sweepShadowTempDir(shadowDir)
    expect(readdirSync(shadowDir)).toEqual(['keep-me.txt'])
  })
})

describe('mail freshness and isolation', () => {
  it('derives mail freshness from the mail watch checkedAt', async () => {
    let checkedAt: number | null = 1_000_000
    const harness = makeWatch({
      mailStatus: () =>
        checkedAt === null
          ? { ...mailWatching(0), state: 'watching' as const, checkedAt: null }
          : mailWatching(checkedAt),
    })
    expect(byId(harness.watch, 'mail').state).toBe('fresh')
    harness.setNow(1_000_000 + 901_000)
    expect(byId(harness.watch, 'mail').state).toBe('stale')
    checkedAt = null
    expect(byId(harness.watch, 'mail').state).toBe('never-read')
  })

  it('keeps one failing source from changing another row', async () => {
    const harness = makeWatch({
      ...workbookOk,
      shadowCopy: async () => {
        throw Object.assign(new Error('locked'), { code: 'EPERM' })
      },
      calendarPath: () => 'C:\\cal\\flow.json',
      readCalendar: async () => calendarDoc(999_000),
    })
    await harness.watch.pollSource('workbook')
    await harness.watch.pollSource('calendar')
    expect(byId(harness.watch, 'workbook').state).toBe('locked')
    expect(byId(harness.watch, 'calendar').state).toBe('fresh')
    expect(byId(harness.watch, 'mail').state).toBe('fresh')
  })

  it('reports not-configured for every source when nothing is chosen', () => {
    const harness = makeWatch({
      dataSourcePath: () => null,
      calendarPath: () => null,
      mailStatus: () => ({ ...emptyMailStatus(), checkedAt: 500 }),
    })
    const snapshot = harness.watch.snapshot()
    expect(snapshot.sources.map((source) => source.state)).toEqual([
      'not-configured',
      'not-configured',
      'not-configured',
    ])
  })

  it('bounds every row to the freshness schema with no content fields', async () => {
    const { sourcesFreshnessSchema } = await import('../../shared/sources')
    const harness = makeWatch({
      ...workbookOk,
      calendarPath: () => 'C:\\cal\\flow.json',
      readCalendar: async () => calendarDoc(999_000, 'SECRET-SUBJECT-3344'),
    })
    await harness.watch.pollSource('workbook')
    await harness.watch.pollSource('calendar')
    const parsed = sourcesFreshnessSchema.parse(harness.watch.snapshot())
    expect(parsed.sources).toHaveLength(3)
    expect(JSON.stringify(parsed)).not.toContain('SECRET-SUBJECT-3344')
    for (const entry of parsed.sources) {
      expect(Object.keys(entry).toSorted()).toEqual(
        ['fileName', 'id', 'lastReadAt', 'note', 'sourceAt', 'state'].toSorted(),
      )
    }
  })
})

describe('demo source transitions', () => {
  it('clears a pending demo calendar poll without reading the restored real source', async () => {
    let path = '/tmp/sample-calendar.json'
    let complete: (document: CalendarDocument) => void = () => {}
    const reads: string[] = []
    const { watch } = makeWatch({
      calendarPath: () => path,
      sampleSource: (id) => id === 'calendar' && path.includes('sample'),
      readCalendar: (selected) => {
        reads.push(selected)
        return new Promise((resolve) => {
          complete = resolve
        })
      },
    })
    const poll = watch.pollSource('calendar')
    expect(watch.snapshot().sources[1]?.note).toContain('Sample data')
    const queued = watch.readActivatedSample('calendar', () => true)
    path = '/tmp/restored-real.json'
    watch.invalidate('calendar')
    expect(watch.snapshot().sources[1]).toMatchObject({
      state: 'never-read',
      fileName: 'restored-real.json',
      sourceAt: null,
    })
    complete(calendarDoc(1_000_000))
    await Promise.all([poll, queued])
    expect(reads).toEqual(['/tmp/sample-calendar.json'])
    expect(watch.snapshot().sources[1]).toMatchObject({
      state: 'never-read',
      fileName: 'restored-real.json',
      sourceAt: null,
    })
  })
})

describe('freshness after changing a source in Settings', () => {
  it('cannot inherit an old sheet’s last successful time when a new mapping is locked', async () => {
    let sheet = 'Sales'
    let locked = false
    const path = '/data/sales.xlsx'
    const { watch } = makeWatch({
      ...workbookOk,
      resolveWorkbook: () => ({
        name: 'sales.xlsx',
        path,
        mapping: {
          filePath: path,
          sheet,
          columns: {
            deal: 'Deal',
            region: 'Region',
            stage: 'Stage',
            amount: 'Amount',
            close: 'Close date',
          },
        },
      }),
      statWorkbook: async () => {
        if (locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return { mtimeMs: 5000, size: 9 }
      },
    })
    expect((await watch.pollSource('workbook')).state).toBe('fresh')
    sheet = 'Archive'
    locked = true
    expect(await watch.pollSource('workbook')).toMatchObject({
      state: 'locked',
      sourceAt: null,
      lastReadAt: null,
      fileName: 'sales.xlsx',
    })
  })

  it('notifies a visible change of workbook even when both files are fresh', async () => {
    let name = 'week-one.csv'
    const { watch, changed } = makeWatch({
      ...workbookOk,
      resolveWorkbook: () => ({ name, path: name, mapping: null }),
    })
    await watch.pollSource('workbook')
    const initial = changed.length
    name = 'week-two.csv'
    await watch.pollSource('workbook')
    expect(changed).toHaveLength(initial + 1)
    await watch.pollSource('workbook')
    expect(changed).toHaveLength(initial + 1)
    expect(byId(watch, 'workbook').fileName).toBe('week-two.csv')
  })

  it('reads the new workbook once if a settings refresh joined an earlier poll', async () => {
    let chosen = 'before.csv'
    const reads: string[] = []
    const { watch } = makeWatch({
      ...workbookOk,
      resolveWorkbook: () => ({ name: chosen, path: chosen, mapping: null }),
      statWorkbook: async (path) => {
        reads.push(path)
        return { mtimeMs: 123, size: 1 }
      },
    })
    const first = watch.pollSource('workbook')
    chosen = 'after.csv'
    const refresh = watch.pollSource('workbook')
    expect(refresh).toBe(first)
    expect(await refresh).toMatchObject({ state: 'fresh', fileName: 'after.csv' })
    expect(reads).toEqual(['before.csv', 'after.csv'])
    expect(byId(watch, 'workbook').fileName).toBe('after.csv')
  })

  it('cannot publish a stale calendar path if a settings change joined another poll', async () => {
    let chosen: string | null = 'old.json'
    const { watch } = makeWatch({ calendarPath: () => chosen })
    const old = watch.pollSource('calendar')
    chosen = null
    expect(watch.pollSource('calendar')).toBe(old)
    expect(await old).toMatchObject({ state: 'not-configured', fileName: null, lastReadAt: null })
    expect(byId(watch, 'calendar').fileName).toBeNull()
  })

  it('drops an obsolete result instead of endlessly chasing repeated source changes', async () => {
    let reads = 0
    let path = 'old.json'
    const { watch } = makeWatch({
      calendarPath: () => path,
      readCalendar: async () => {
        reads++
        path = reads === 1 ? 'new.json' : 'newer.json'
        return calendarDoc(999_000)
      },
    })
    const result = await watch.pollSource('calendar')
    expect(reads).toBe(2)
    expect(result).toMatchObject({ state: 'never-read', lastReadAt: null, fileName: 'newer.json' })
    expect(await watch.pollSource('calendar')).toMatchObject({
      state: 'fresh',
      fileName: 'newer.json',
    })
  })
})
