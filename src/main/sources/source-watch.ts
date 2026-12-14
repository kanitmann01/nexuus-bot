import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { MailStatus } from '../../shared/mail'
import {
  SOURCE_IDS,
  type SourceFreshnessRow,
  type SourceId,
  type SourcesFreshness,
} from '../../shared/sources'
import { type ActivityRecorder, recordSafely } from '../activity/activity-store'
import {
  type CalendarDocument,
  CalendarFileError,
  readCalendarDocument,
} from '../calendar/calendar-file'
import { type CalendarDatabase, getCalendarPath } from '../calendar/calendar-store'
import type { DatabaseHandle } from '../database/database'
import type { SettingsDatabase } from '../database/settings-repository'
import { MAIL_POLL_INTERVAL_MS } from '../mail/mail-service'
import {
  countWorkbookRowsInBytes,
  MAX_WORKBOOK_BYTES,
  type ResolvedWorkbookSource,
  resolveWorkbookSource,
  WorkbookDeltaError,
} from '../workbook/workbook-delta-service'
import { isLockedFsError, isMissingFsError, withShadowCopy } from './workbook-shadow'

/** Workbook re-read cadence: hourly, on the main thread's budget once an hour. */
export const WORKBOOK_POLL_INTERVAL_MS = 3_600_000
/** Calendar re-read cadence: every 15 minutes. */
export const CALENDAR_POLL_INTERVAL_MS = 900_000
/** Calendar data older than this (by its own generatedAt) is stale. */
export const CALENDAR_STALE_MS = 6 * 3_600_000

export type SourceDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'> &
  SettingsDatabase &
  CalendarDatabase

type TimerHandle = ReturnType<typeof setInterval>

export interface SourceWatchOptions {
  readonly database: SourceDatabase
  /** The data folder path, or null when no data source is set. */
  readonly dataSourcePath: () => string | null
  readonly mailStatus: () => MailStatus
  /** Forces one mail pass; the mail watch's own single-flight joins duplicates. */
  readonly pollMail: () => Promise<unknown>
  /** App-owned temp folder for workbook shadow copies. */
  readonly tempDir: string
  /** Epoch milliseconds; injected so tests never read the wall clock. */
  readonly clock: () => number
  /** Called only when a source state bucket changes, never per unchanged poll. */
  readonly onChanged?: ((freshness: SourcesFreshness) => void) | undefined
  /** Trail recorder: basename, status and count or error code only. */
  readonly activity?: ActivityRecorder | undefined
  readonly intervalsMs?:
    | {
        readonly workbook?: number | undefined
        readonly calendar?: number | undefined
        readonly mail?: number | undefined
      }
    | undefined
  readonly setTimer?: ((fn: () => void, ms: number) => TimerHandle) | undefined
  readonly clearTimer?: ((handle: TimerHandle) => void) | undefined
  // Test seams. Production defaults are the real resolution, shadow copy,
  // bytes reader, row counter and calendar reader above.
  readonly resolveWorkbook?: (() => ResolvedWorkbookSource | null) | undefined
  readonly statWorkbook?: ((path: string) => Promise<{ mtimeMs: number; size: number }>) | undefined
  readonly shadowCopy?: typeof withShadowCopy | undefined
  readonly readBytes?: ((path: string) => Promise<Buffer>) | undefined
  readonly countWorkbookRows?: typeof countWorkbookRowsInBytes | undefined
  readonly calendarPath?: (() => string | null) | undefined
  readonly readCalendar?: ((path: string, now: number) => Promise<CalendarDocument>) | undefined
}

interface LastGood {
  readonly fileName: string
  readonly sourceAt: number
  readonly lastReadAt: number
  readonly count: number
  readonly signature: string
}

const row = (input: SourceFreshnessRow): SourceFreshnessRow => input

const baseName = (path: string): string => basename(path)

/**
 * Watches the workbook and calendar on intervals and reports honest
 * freshness for all three sources, mail included. One poll per source at a
 * time: a tick that finds a poll running is skipped, never queued, and a
 * Read now joins the running poll instead of starting a second. Watchers
 * make no model calls; each completed workbook or calendar pass is one
 * routine File row on the activity trail (mail polls already record their
 * own Mail row inside the mail watch, so they are not recorded twice here).
 */
export class SourceWatch {
  private readonly inFlight = new Map<SourceId, Promise<SourceFreshnessRow>>()
  private readonly timers = new Map<SourceId, TimerHandle>()
  private readonly resumePending = new Set<SourceId>()
  private workbookState: SourceFreshnessRow
  private calendarState: SourceFreshnessRow
  private lastGoodWorkbook: LastGood | null = null
  private lastGoodCalendar: LastGood | null = null
  private lastEmittedSignature: string

  constructor(private readonly options: SourceWatchOptions) {
    this.workbookState = this.initialWorkbookRow()
    this.calendarState = this.initialCalendarRow()
    this.lastEmittedSignature = this.signature(this.snapshot())
  }

  /** The current freshness rows, in workbook, calendar, mail order. */
  snapshot(): SourcesFreshness {
    return {
      sources: [
        this.applyResume(this.workbookState),
        this.applyResume(this.calendarState),
        this.applyResume(this.mailRow()),
      ],
    }
  }

  /** Polls once now, then on each source interval, until stopped. */
  start(): void {
    if (this.timers.size > 0) return
    const setTimer = this.options.setTimer ?? ((fn, ms) => setInterval(fn, ms))
    const intervals: Record<SourceId, number> = {
      workbook: this.options.intervalsMs?.workbook ?? WORKBOOK_POLL_INTERVAL_MS,
      calendar: this.options.intervalsMs?.calendar ?? CALENDAR_POLL_INTERVAL_MS,
      mail: this.options.intervalsMs?.mail ?? MAIL_POLL_INTERVAL_MS,
    }
    for (const id of SOURCE_IDS) {
      this.tick(id)
      this.timers.set(
        id,
        setTimer(() => this.tick(id), intervals[id]),
      )
    }
  }

  /** Stops every interval. A poll already running is left to settle. */
  stop(): void {
    const clearTimer = this.options.clearTimer ?? ((handle) => clearInterval(handle))
    for (const handle of this.timers.values()) clearTimer(handle)
    this.timers.clear()
  }

  /**
   * After sleep, every source reads again right away. Until each poll
   * completes its row reports stale with the last read time, never fresh.
   */
  resume(): Promise<SourceFreshnessRow[]> {
    for (const id of SOURCE_IDS) this.resumePending.add(id)
    this.emitIfBucketChanged()
    return Promise.all(SOURCE_IDS.map((id) => this.pollSource(id)))
  }

  /** One pass for one source; concurrent callers share the running pass. */
  pollSource(id: SourceId): Promise<SourceFreshnessRow> {
    const running = this.inFlight.get(id)
    if (running !== undefined) return running
    const pass = this.runPass(id).finally(() => {
      this.inFlight.delete(id)
      this.resumePending.delete(id)
      this.emitIfBucketChanged()
    })
    this.inFlight.set(id, pass)
    return pass
  }

  private tick(id: SourceId): void {
    // Slow poll: skip this tick entirely. Nothing is queued behind it.
    if (this.inFlight.has(id)) return
    void this.pollSource(id)
  }

  private async runPass(id: SourceId): Promise<SourceFreshnessRow> {
    if (id === 'workbook') return this.pollWorkbook()
    if (id === 'calendar') return this.pollCalendar()
    return this.pollMail()
  }

  private emitIfBucketChanged(): void {
    const freshness = this.snapshot()
    const signature = this.signature(freshness)
    if (signature === this.lastEmittedSignature) return
    this.lastEmittedSignature = signature
    this.options.onChanged?.(freshness)
  }

  private signature(freshness: SourcesFreshness): string {
    return freshness.sources.map((entry) => `${entry.id}:${entry.state}`).join(',')
  }

  private applyResume(entry: SourceFreshnessRow): SourceFreshnessRow {
    if (!this.resumePending.has(entry.id) || entry.state !== 'fresh') return entry
    return row({ ...entry, state: 'stale', note: 'Waiting to re-read after resume.' })
  }

  private recordFile(target: string, status: string, detailCode: string): void {
    recordSafely(this.options.activity, {
      kind: 'File',
      action: 'read',
      target,
      status,
      detailCode,
      routine: true,
    })
  }

  private initialWorkbookRow(): SourceFreshnessRow {
    if (this.options.dataSourcePath() === null) {
      return row({
        id: 'workbook',
        state: 'not-configured',
        lastReadAt: null,
        sourceAt: null,
        fileName: null,
        note: 'No data source is set.',
      })
    }
    return row({
      id: 'workbook',
      state: 'never-read',
      lastReadAt: null,
      sourceAt: null,
      fileName: null,
      note: 'Not read yet.',
    })
  }

  private initialCalendarRow(): SourceFreshnessRow {
    const path = this.calendarPath()
    if (path === null) {
      return row({
        id: 'calendar',
        state: 'not-configured',
        lastReadAt: null,
        sourceAt: null,
        fileName: null,
        note: 'No calendar file is chosen.',
      })
    }
    return row({
      id: 'calendar',
      state: 'never-read',
      lastReadAt: null,
      sourceAt: null,
      fileName: baseName(path),
      note: 'Not read yet.',
    })
  }

  private calendarPath(): string | null {
    try {
      return this.options.calendarPath?.() ?? getCalendarPath(this.options.database)
    } catch {
      return null
    }
  }

  private resolveWorkbook(): ResolvedWorkbookSource | null {
    if (this.options.resolveWorkbook !== undefined) return this.options.resolveWorkbook()
    const dataSourcePath = this.options.dataSourcePath()
    if (dataSourcePath === null) return null
    return resolveWorkbookSource(this.options.database, dataSourcePath)
  }

  private mailRow(): SourceFreshnessRow {
    const status = this.options.mailStatus()
    const mailInterval = this.options.intervalsMs?.mail ?? MAIL_POLL_INTERVAL_MS
    const fileName = status.folder === null ? null : baseName(status.folder)
    if (status.state === 'unconfigured') {
      return row({
        id: 'mail',
        state: 'not-configured',
        lastReadAt: status.checkedAt,
        sourceAt: status.checkedAt,
        fileName,
        note: 'No mail folder is set.',
      })
    }
    if (status.state === 'error') {
      return row({
        id: 'mail',
        state: 'unreadable',
        lastReadAt: status.checkedAt,
        sourceAt: status.checkedAt,
        fileName,
        note: 'The mail folder could not be read.',
      })
    }
    if (status.checkedAt === null) {
      return row({
        id: 'mail',
        state: 'never-read',
        lastReadAt: null,
        sourceAt: null,
        fileName,
        note: 'Not read yet.',
      })
    }
    const fresh = this.options.clock() - status.checkedAt <= mailInterval
    return row({
      id: 'mail',
      state: fresh ? 'fresh' : 'stale',
      lastReadAt: status.checkedAt,
      sourceAt: status.checkedAt,
      fileName,
      note: fresh ? '' : 'Mail has not been checked recently.',
    })
  }

  private async pollMail(): Promise<SourceFreshnessRow> {
    try {
      await this.options.pollMail()
    } catch {
      // The mail watch records its own outcome; a failed pass still derives
      // an honest row from its status below.
    }
    return this.mailRow()
  }

  private workbookMissingRow(fileName: string | null, code: string): SourceFreshnessRow {
    const good = this.lastGoodWorkbook
    if (good !== null) {
      this.recordFile(good.fileName, 'stale', `error=${code}`)
      return row({
        id: 'workbook',
        state: 'stale',
        lastReadAt: good.lastReadAt,
        sourceAt: good.sourceAt,
        fileName: good.fileName,
        note: 'Waiting for the workbook file to return.',
      })
    }
    this.recordFile(fileName ?? 'workbook', 'missing', `error=${code}`)
    return row({
      id: 'workbook',
      state: 'missing',
      lastReadAt: this.options.clock(),
      sourceAt: null,
      fileName,
      note: 'No workbook file was found.',
    })
  }

  private async pollWorkbook(): Promise<SourceFreshnessRow> {
    const now = this.options.clock()
    if (this.options.dataSourcePath() === null && this.options.resolveWorkbook === undefined) {
      this.workbookState = row({
        id: 'workbook',
        state: 'not-configured',
        lastReadAt: null,
        sourceAt: null,
        fileName: null,
        note: 'No data source is set.',
      })
      this.recordFile('workbook', 'not-configured', 'error=not-configured')
      return this.workbookState
    }
    let resolved: ResolvedWorkbookSource | null
    try {
      resolved = this.resolveWorkbook()
    } catch {
      resolved = null
    }
    if (resolved === null) {
      this.workbookState = this.workbookMissingRow(null, 'not_found')
      return this.workbookState
    }
    const statFn = this.options.statWorkbook ?? ((path: string) => stat(path))
    let info: { mtimeMs: number; size: number }
    try {
      info = await statFn(resolved.path)
    } catch (error) {
      if (isMissingFsError(error)) {
        this.workbookState = this.workbookMissingRow(resolved.name, 'not_found')
        return this.workbookState
      }
      if (isLockedFsError(error)) {
        this.workbookState = this.workbookLockedRow(resolved.name)
        return this.workbookState
      }
      this.workbookState = this.workbookUnreadableRow(resolved.name, now, 'unreadable')
      return this.workbookState
    }
    if (info.size > MAX_WORKBOOK_BYTES) {
      this.workbookState = this.workbookUnreadableRow(
        resolved.name,
        now,
        'file_too_large',
        'The workbook file is too large.',
      )
      return this.workbookState
    }
    const shadow = this.options.shadowCopy ?? withShadowCopy
    const readBytes = this.options.readBytes ?? ((path: string) => readFile(path))
    const countRows = this.options.countWorkbookRows ?? countWorkbookRowsInBytes
    try {
      const count = await shadow(resolved.path, this.options.tempDir, async (copyPath) => {
        const data = await readBytes(copyPath)
        return countRows(resolved.name, data, resolved.mapping)
      })
      this.lastGoodWorkbook = {
        fileName: resolved.name,
        sourceAt: Math.trunc(info.mtimeMs),
        lastReadAt: now,
        count,
        signature: '',
      }
      this.workbookState = row({
        id: 'workbook',
        state: 'fresh',
        lastReadAt: now,
        sourceAt: Math.trunc(info.mtimeMs),
        fileName: resolved.name,
        note: '',
      })
      this.recordFile(resolved.name, 'fresh', `rows=${count}`)
      return this.workbookState
    } catch (error) {
      if (isLockedFsError(error) || (error instanceof Error && isLockedFsError(error))) {
        this.workbookState = this.workbookLockedRow(resolved.name)
      } else if (isMissingFsError(error)) {
        this.workbookState = this.workbookMissingRow(resolved.name, 'not_found')
      } else if (error instanceof WorkbookDeltaError && error.code === 'file_missing') {
        this.workbookState = this.workbookMissingRow(resolved.name, 'not_found')
      } else if (error instanceof WorkbookDeltaError) {
        this.workbookState = this.workbookUnreadableRow(resolved.name, now, error.code)
      } else {
        this.workbookState = this.workbookUnreadableRow(resolved.name, now, 'unreadable')
      }
      return this.workbookState
    }
  }

  private workbookLockedRow(fileName: string): SourceFreshnessRow {
    const good = this.lastGoodWorkbook
    this.recordFile(fileName, 'locked', 'error=locked')
    return row({
      id: 'workbook',
      state: 'locked',
      lastReadAt: good?.lastReadAt ?? this.options.clock(),
      sourceAt: good?.sourceAt ?? null,
      fileName,
      note: 'Locked in another app. The last good reading is kept.',
    })
  }

  private workbookUnreadableRow(
    fileName: string,
    now: number,
    code: string,
    note = 'The workbook could not be read.',
  ): SourceFreshnessRow {
    this.recordFile(fileName, 'unreadable', `error=${code}`)
    return row({
      id: 'workbook',
      state: 'unreadable',
      lastReadAt: now,
      sourceAt: this.lastGoodWorkbook?.sourceAt ?? null,
      fileName,
      note,
    })
  }

  private calendarStaleRow(fileName: string, code: string, note: string): SourceFreshnessRow {
    const good = this.lastGoodCalendar
    this.recordFile(fileName, 'stale', `error=${code}`)
    return row({
      id: 'calendar',
      state: 'stale',
      lastReadAt: good?.lastReadAt ?? this.options.clock(),
      sourceAt: good?.sourceAt ?? null,
      fileName,
      note,
    })
  }

  private async pollCalendar(): Promise<SourceFreshnessRow> {
    const now = this.options.clock()
    const path = this.calendarPath()
    if (path === null) {
      this.lastGoodCalendar = null
      this.calendarState = row({
        id: 'calendar',
        state: 'not-configured',
        lastReadAt: null,
        sourceAt: null,
        fileName: null,
        note: 'No calendar file is chosen.',
      })
      this.recordFile('calendar', 'not-configured', 'error=not-configured')
      return this.calendarState
    }
    const fileName = baseName(path)
    const readCalendar =
      this.options.readCalendar ??
      ((candidate: string, at: number) => readCalendarDocument({ path: candidate, now: at }))
    let document: CalendarDocument
    try {
      document = await readCalendar(path, now)
    } catch (error) {
      if (error instanceof CalendarFileError && error.code === 'file_missing') {
        this.calendarState =
          this.lastGoodCalendar !== null
            ? this.calendarStaleRow(
                fileName,
                'not_found',
                'Waiting for sync. The last good calendar is kept.',
              )
            : row({
                id: 'calendar',
                state: 'missing',
                lastReadAt: now,
                sourceAt: null,
                fileName,
                note: 'The calendar file was not found.',
              })
        if (this.lastGoodCalendar === null) this.recordFile(fileName, 'missing', 'error=not_found')
        return this.calendarState
      }
      if (
        error instanceof CalendarFileError &&
        error.code === 'unreadable' &&
        this.lastGoodCalendar !== null
      ) {
        // A mid-sync partial file is transient. A definitively wrong shape
        // (no_events) still reports unreadable below, even after a good read.
        this.calendarState = this.calendarStaleRow(
          fileName,
          'unreadable',
          'Waiting for sync. The last good calendar is kept.',
        )
        return this.calendarState
      }
      const code = error instanceof CalendarFileError ? error.code : 'unreadable'
      this.recordFile(fileName, 'unreadable', `error=${code}`)
      this.calendarState = row({
        id: 'calendar',
        state: 'unreadable',
        lastReadAt: now,
        sourceAt: this.lastGoodCalendar?.sourceAt ?? null,
        fileName,
        note: 'The calendar file could not be read.',
      })
      return this.calendarState
    }
    const signature = document.events
      .map((event) => `${event.uid}@${event.startsAt}:${event.endsAt ?? ''}:${event.summary}`)
      .join('|')
    const previous = this.lastGoodCalendar
    let sourceAt: number
    if (document.generatedAt !== null) {
      sourceAt = document.generatedAt
    } else if (previous !== null && previous.signature === signature) {
      // No DTSTAMP and the same events: keep the last good read time as the
      // source time, so an unchanged file does eventually report stale.
      sourceAt = previous.sourceAt
    } else {
      sourceAt = now
    }
    this.lastGoodCalendar = {
      fileName,
      sourceAt,
      lastReadAt: now,
      count: document.events.length,
      signature,
    }
    if (now - sourceAt > CALENDAR_STALE_MS) {
      this.calendarState = row({
        id: 'calendar',
        state: 'stale',
        lastReadAt: now,
        sourceAt,
        fileName,
        note: 'Calendar data is older than 6 hours.',
      })
      this.recordFile(fileName, 'stale', `events=${document.events.length}`)
      return this.calendarState
    }
    this.calendarState = row({
      id: 'calendar',
      state: 'fresh',
      lastReadAt: now,
      sourceAt,
      fileName,
      note: '',
    })
    this.recordFile(fileName, 'fresh', `events=${document.events.length}`)
    return this.calendarState
  }
}
