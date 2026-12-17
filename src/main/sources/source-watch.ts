import { readFile, stat } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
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
  readValidatedCalendarDocument,
} from '../calendar/calendar-file'
import { type CalendarDatabase, getCalendarPath } from '../calendar/calendar-store'
import type { DatabaseHandle } from '../database/database'
import type { SettingsDatabase } from '../database/settings-repository'
import { MAIL_POLL_INTERVAL_MS } from '../mail/mail-service'
import {
  countWorkbookRowsInBytes,
  MAX_WORKBOOK_BYTES,
  type ResolvedWorkbookSource,
  requireWorkbookActive,
  resolveWorkbookSource,
  WorkbookDeltaError,
  workbookIsPaused,
  workbookReadEpoch,
} from '../workbook/workbook-delta-service'
import {
  isLockedFsError,
  isMissingFsError,
  sweepShadowTempDir,
  withShadowCopy,
} from './workbook-shadow'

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
  readonly sampleSource?: (id: SourceId) => boolean
  readonly mailStatus: () => MailStatus
  /** Forces one mail pass; the mail watch's own single-flight joins duplicates. */
  readonly pollMail: () => Promise<unknown>
  /** App-owned temp folder for workbook shadow copies. */
  readonly tempDir: string
  /** Epoch milliseconds; injected so tests never read the wall clock. */
  readonly clock: () => number
  /** Called when a state bucket or visible source changes, never per unchanged poll. */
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
  /** Startup sweep of orphan shadow copies; injectable for tests. */
  readonly sweepShadow?: ((tempDir: string) => void) | undefined
}

interface LastGood {
  readonly fileName: string
  /** The resolved source path this reading came from. Last-good is keyed by
   * it: a poll resolving a different path drops it before classifying, so a
   * switched data folder, workbook file or calendar file can never inherit
   * the previous source's name, times or stale-good claims. The drop happens
   * at the next poll for that source (interval or Read now); until then the
   * panel still shows the previous source, which the PR body documents. */
  readonly path: string
  /** Workbook only: the data folder the reading came from, used when the
   * current folder resolves no file at all (legacy names all missing). */
  readonly folderPath?: string | undefined
  readonly sourceAt: number
  readonly lastReadAt: number
  readonly count: number
  readonly signature: string
}

const row = (input: SourceFreshnessRow): SourceFreshnessRow => input

/**
 * Base name across both separators, on every platform: `node:path` basename
 * is platform-native, so a Windows-style stored path would leak directories
 * into the bounded fileName field on Linux/macOS (CI caught this).
 */
const baseName = (path: string): string =>
  path
    .split(/[\\/]/)
    .filter((part) => part.length > 0)
    .at(-1) ?? path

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
  private readonly sourceEpoch = new Map<SourceId, number>()
  private readonly resumePending = new Set<SourceId>()
  private workbookState: SourceFreshnessRow
  private workbookEpoch: string
  private calendarState: SourceFreshnessRow
  private lastGoodWorkbook: LastGood | null = null
  private lastGoodCalendar: LastGood | null = null
  private lastEmittedSignature: string

  constructor(private readonly options: SourceWatchOptions) {
    this.workbookEpoch = workbookReadEpoch(this.options.database)
    this.workbookState = this.initialWorkbookRow()
    this.calendarState = this.initialCalendarRow()
    this.lastEmittedSignature = this.signature(this.snapshot())
  }

  /** The current freshness rows, in workbook, calendar, mail order. */
  snapshot(): SourcesFreshness {
    return {
      sources: [this.syncWorkbookPause(), this.calendarState, this.mailRow()].map((current) => {
        const entry = this.applyResume(current)
        return this.options.sampleSource?.(entry.id)
          ? { ...entry, note: entry.note ? `Sample data. ${entry.note}` : 'Sample data.' }
          : entry
      }),
    }
  }

  /** Polls once now, then on each source interval, until stopped. */
  start(): void {
    if (this.timers.size > 0) return
    // Bounded best-effort sweep of shadow copies a previous run orphaned.
    try {
      ;(this.options.sweepShadow ?? sweepShadowTempDir)(this.options.tempDir)
    } catch {
      // The sweep is hygiene only; it must never block startup polls.
    }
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

  /**
   * Polls every source now for one loop pass. Joins a poll already running
   * instead of starting a second; a down source resolves to its own honest
   * freshness row, never a rejected pass.
   */
  pollAll(): Promise<SourceFreshnessRow[]> {
    return Promise.all(SOURCE_IDS.map((id) => this.pollSource(id)))
  }

  /** Discard freshness from a replaced source without reading its replacement. */
  invalidate(id: 'workbook' | 'calendar'): void {
    this.sourceEpoch.set(id, (this.sourceEpoch.get(id) ?? 0) + 1)
    this.resetSourceRow(id)
    this.emitIfBucketChanged()
  }

  private resetSourceRow(id: 'workbook' | 'calendar'): SourceFreshnessRow {
    if (id === 'workbook') {
      this.lastGoodWorkbook = null
      this.workbookState = this.initialWorkbookRow()
      return this.workbookState
    }
    this.lastGoodCalendar = null
    this.calendarState = this.initialCalendarRow()
    return this.calendarState
  }

  /** Start a read of an explicitly activated sample only if it is still selected. */
  async readActivatedSample(id: 'workbook' | 'calendar', allow: () => boolean): Promise<void> {
    const epoch = this.sourceEpoch.get(id)
    await this.inFlight.get(id)
    if (this.sourceEpoch.get(id) === epoch && allow() && this.options.sampleSource?.(id))
      await this.pollSource(id)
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
    if (id === 'mail') return this.pollMail()
    const sourceEpoch = this.sourceEpoch.get(id)
    // A Settings refresh can join a pass that was already reading the
    // previous file. Read its replacement once, still single-flight. If
    // selection changes again, show the honest initial state until retry.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (id === 'workbook') {
        const epoch = workbookReadEpoch(this.options.database)
        this.syncWorkbookPause()
        if (workbookIsPaused(epoch)) return this.workbookState
        const selected = this.workbookChoice()
        const result = await this.pollWorkbook(selected.resolved, selected.folder, epoch)
        if (sourceEpoch !== this.sourceEpoch.get(id)) return this.resetSourceRow(id)
        if (epoch !== workbookReadEpoch(this.options.database)) {
          this.syncWorkbookPause()
          continue
        }
        if (JSON.stringify(selected) === JSON.stringify(this.workbookChoice())) return result
        this.lastGoodWorkbook = null
        this.workbookState = this.initialWorkbookRow()
      } else {
        const selected = this.calendarPath()
        const result = await this.pollCalendar(selected)
        if (sourceEpoch !== this.sourceEpoch.get(id)) return this.resetSourceRow(id)
        if (selected === this.calendarPath()) return result
        this.lastGoodCalendar = null
        this.calendarState = this.initialCalendarRow()
      }
    }
    return id === 'workbook' ? this.workbookState : this.calendarState
  }

  private emitIfBucketChanged(): void {
    const freshness = this.snapshot()
    const signature = this.signature(freshness)
    if (signature === this.lastEmittedSignature) return
    this.lastEmittedSignature = signature
    this.options.onChanged?.(freshness)
  }

  private signature(freshness: SourcesFreshness): string {
    return JSON.stringify(
      freshness.sources.map(({ id, state, fileName, sourceAt }) => [
        id,
        state,
        fileName,
        id === 'mail' ? null : sourceAt,
      ]),
    )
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
    if (workbookIsPaused(workbookReadEpoch(this.options.database)))
      return row({
        id: 'workbook',
        state: 'paused',
        lastReadAt: null,
        sourceAt: null,
        fileName: null,
        note: 'Mapping and history are kept. Resume in Settings.',
      })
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

  private syncWorkbookPause(): SourceFreshnessRow {
    const epoch = workbookReadEpoch(this.options.database)
    if (epoch !== this.workbookEpoch) {
      this.workbookEpoch = epoch
      this.lastGoodWorkbook = null
      this.workbookState = this.initialWorkbookRow()
    }
    return this.workbookState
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

  private workbookChoice(): { folder: string | null; resolved: ResolvedWorkbookSource | null } {
    const folder = this.options.dataSourcePath()
    try {
      if (this.options.resolveWorkbook) return { folder, resolved: this.options.resolveWorkbook() }
      return {
        folder,
        resolved: folder === null ? null : resolveWorkbookSource(this.options.database, folder),
      }
    } catch {
      return { folder, resolved: null }
    }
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

  /**
   * Drops the workbook last-good when this poll resolves a different source:
   * a different resolved path (mapping or picker change), or no file at all
   * in a different data folder (data-source switch to an empty folder). The
   * same folder with every legacy name temporarily gone keeps its last-good,
   * so a transient deletion still reads stale/waiting for that file. The row
   * this poll then computes is bucket-checked by `pollSource` as usual, so a
   * changed bucket fires `sources:changed`.
   */
  private dropWorkbookGoodIfSourceChanged(resolved: ResolvedWorkbookSource | null): void {
    const good = this.lastGoodWorkbook
    if (good === null) return
    if (resolved !== null) {
      const folder = this.options.dataSourcePath()
      if (
        resolved.path !== good.path ||
        (folder !== null && resolvePath(folder) !== good.folderPath) ||
        JSON.stringify(resolved.mapping) !== good.signature
      )
        this.lastGoodWorkbook = null
      return
    }
    const folder = this.options.dataSourcePath()
    if (
      folder !== null &&
      good.folderPath !== undefined &&
      resolvePath(folder) !== good.folderPath
    ) {
      this.lastGoodWorkbook = null
    }
  }

  /** Drops the calendar last-good when the chosen file changed. */
  private dropCalendarGoodIfPathChanged(path: string): void {
    if (this.lastGoodCalendar !== null && this.lastGoodCalendar.path !== path) {
      this.lastGoodCalendar = null
    }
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
      // lastReadAt is the last successful read time (see shared model): a
      // source never successfully read reports null here, never attempt time.
      lastReadAt: null,
      sourceAt: null,
      fileName,
      note: 'No workbook file was found.',
    })
  }

  private async pollWorkbook(
    resolved: ResolvedWorkbookSource | null,
    folder: string | null,
    epoch: string,
  ): Promise<SourceFreshnessRow> {
    const now = this.options.clock()
    if (folder === null && this.options.resolveWorkbook === undefined) {
      this.lastGoodWorkbook = null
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
    this.dropWorkbookGoodIfSourceChanged(resolved)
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
      this.workbookState = this.workbookUnreadableRow(resolved.name, 'unreadable')
      return this.workbookState
    }
    if (info.size > MAX_WORKBOOK_BYTES) {
      this.workbookState = this.workbookUnreadableRow(
        resolved.name,
        'file_too_large',
        'The workbook file is too large.',
      )
      return this.workbookState
    }
    const shadow = this.options.shadowCopy ?? withShadowCopy
    const readBytes = this.options.readBytes ?? ((path: string) => readFile(path))
    const countRows = this.options.countWorkbookRows ?? countWorkbookRowsInBytes
    try {
      requireWorkbookActive(this.options.database, epoch)
      const count = await shadow(resolved.path, this.options.tempDir, async (copyPath) => {
        requireWorkbookActive(this.options.database, epoch)
        const data = await readBytes(copyPath)
        requireWorkbookActive(this.options.database, epoch)
        return countRows(resolved.name, data, resolved.mapping)
      })
      requireWorkbookActive(this.options.database, epoch)
      this.lastGoodWorkbook = {
        fileName: resolved.name,
        path: resolved.path,
        folderPath: folder === null ? undefined : resolvePath(folder),
        sourceAt: Math.trunc(info.mtimeMs),
        lastReadAt: now,
        count,
        signature: JSON.stringify(resolved.mapping),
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
      if (epoch !== workbookReadEpoch(this.options.database)) return this.syncWorkbookPause()
      if (isLockedFsError(error) || (error instanceof Error && isLockedFsError(error))) {
        this.workbookState = this.workbookLockedRow(resolved.name)
      } else if (isMissingFsError(error)) {
        this.workbookState = this.workbookMissingRow(resolved.name, 'not_found')
      } else if (error instanceof WorkbookDeltaError && error.code === 'file_missing') {
        this.workbookState = this.workbookMissingRow(resolved.name, 'not_found')
      } else if (error instanceof WorkbookDeltaError) {
        this.workbookState = this.workbookUnreadableRow(resolved.name, error.code)
      } else {
        this.workbookState = this.workbookUnreadableRow(resolved.name, 'unreadable')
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
      // Honest rule for every failure row: lastReadAt is the last successful
      // read of this path, or null when there has never been one. A first-ever
      // locked poll therefore shows Never read beside Locked, and only a
      // last-good reading earns the kept-reading clause in the note.
      lastReadAt: good?.lastReadAt ?? null,
      sourceAt: good?.sourceAt ?? null,
      fileName,
      note:
        good !== null
          ? 'Locked in another app. The last good reading is kept.'
          : 'Locked in another app.',
    })
  }

  private workbookUnreadableRow(
    fileName: string,
    code: string,
    note = 'The workbook could not be read.',
  ): SourceFreshnessRow {
    this.recordFile(fileName, 'unreadable', `error=${code}`)
    const good = this.lastGoodWorkbook
    return row({
      id: 'workbook',
      state: 'unreadable',
      lastReadAt: good?.lastReadAt ?? null,
      sourceAt: good?.sourceAt ?? null,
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
      lastReadAt: good?.lastReadAt ?? null,
      sourceAt: good?.sourceAt ?? null,
      fileName,
      note,
    })
  }

  private async pollCalendar(path: string | null): Promise<SourceFreshnessRow> {
    const now = this.options.clock()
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
    this.dropCalendarGoodIfPathChanged(path)
    // The validated reader is the production path here, so classification is
    // on real reader errors, never fabricated ones:
    // - file_missing (transient): stale/waiting with last-good, else missing.
    // - unreadable (transient candidate: flow JSON that does not parse at
    //   all, i.e. a truncated mid-sync write, plus other read failures):
    //   stale/waiting with last-good, else unreadable.
    // - malformed (structural: parsed-but-wrong-shape flow JSON, ICS with
    //   no VCALENDAR or no VEVENT, zero-byte, non-calendar text) and
    //   file_too_large: unreadable even after a good read. The last-good is
    //   kept internally unoverwritten (a later valid read restores fresh),
    //   but the row says unreadable plainly and never claims waiting-for-sync.
    // - success (validated, possibly zero in-window events): fresh or
    //   stale-by-age, and the last-good is overwritten.
    const readCalendar =
      this.options.readCalendar ??
      ((candidate: string, at: number) =>
        readValidatedCalendarDocument({ path: candidate, now: at }))
    let document: CalendarDocument
    try {
      document = await readCalendar(path, now)
    } catch (error) {
      const code = error instanceof CalendarFileError ? error.code : 'unreadable'
      if (code === 'file_missing' || code === 'unreadable') {
        if (this.lastGoodCalendar !== null) {
          this.calendarState = this.calendarStaleRow(
            fileName,
            code === 'file_missing' ? 'not_found' : code,
            'Waiting for sync. The last good calendar is kept.',
          )
          return this.calendarState
        }
        if (code === 'file_missing') {
          this.recordFile(fileName, 'missing', 'error=not_found')
          this.calendarState = row({
            id: 'calendar',
            state: 'missing',
            lastReadAt: null,
            sourceAt: null,
            fileName,
            note: 'The calendar file was not found.',
          })
          return this.calendarState
        }
      }
      this.recordFile(fileName, 'unreadable', `error=${code}`)
      const good = this.lastGoodCalendar
      this.calendarState = row({
        id: 'calendar',
        state: 'unreadable',
        lastReadAt: good?.lastReadAt ?? null,
        sourceAt: good?.sourceAt ?? null,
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
      path,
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
