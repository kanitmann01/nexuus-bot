import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { MailStatus } from '../../shared/mail'
import { emptyMailStatus, MAIL_THREAD_ITEM_PREFIX } from '../../shared/mail'
import type { DatabaseHandle } from '../database/database'
import {
  findInboxItem,
  type MailItemUpsert,
  markInboxItemRead,
  upsertMailThreadItem,
} from '../database/inbox-repository'
import { getMailFolder, MAIL_FOLDER_SETTING_KEY, setSetting } from '../database/settings-repository'
import {
  asMailFolderError,
  latestByThread,
  normalizeMailFolder,
  readMailFolderReported,
  withThreads,
} from './mail-core'
import { handled, markHandled } from './mail-store'

/** Only the ORM and the synchronous connection are needed. */
export type MailDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

/** Where the last check's outcome is kept; it is not a database row. */
export const MAIL_STATUS_FILE = 'mail-status.json'

const threadKey = (thread: string): string => thread.trim() || '(no subject)'

/** The inbox id one mail thread owns, stable across polls. */
export const mailThreadItemId = (thread: string): string =>
  `${MAIL_THREAD_ITEM_PREFIX}${threadKey(thread)}`

const readStatusFile = (path: string): MailStatus => {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<MailStatus>
    return {
      ...emptyMailStatus(),
      ...parsed,
      state:
        parsed.state === 'watching' || parsed.state === 'error' ? parsed.state : 'unconfigured',
    }
  } catch {
    return emptyMailStatus()
  }
}

/** Writes the status atomically: a reader sees the old document or the new one. */
const writeStatusFile = (path: string, status: MailStatus): void => {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

export interface MailWatchOptions {
  readonly database: MailDatabase
  readonly dataDirectory: string
  /** Epoch milliseconds; injected so tests never read the wall clock. */
  readonly clock: () => number
  /** Called after a pass that changed the inbox, so the UI can refetch. */
  readonly onChanged?: () => void
  /** Overrides the OneDrive default; tests pass null to stay hermetic. */
  readonly folderFallback?: string | null | undefined
}

/**
 * One watched mail folder: poll it, file its threads into the inbox, report.
 *
 * The folder is the source of truth and messages are never persisted - only
 * one inbox line per thread, updated in place as newer mail arrives. Polls
 * never overlap: a second call while one runs joins the same promise, so two
 * readers can never interleave their reads and filings.
 */
export class MailWatch {
  private readonly statusPath: string
  private inFlight: Promise<MailStatus> | null = null
  private lastStatus: MailStatus

  constructor(private readonly options: MailWatchOptions) {
    this.statusPath = join(options.dataDirectory, MAIL_STATUS_FILE)
    this.lastStatus = readStatusFile(this.statusPath)
  }

  /** The last outcome this process saw, or the persisted one at startup. */
  status(): MailStatus {
    return this.lastStatus
  }

  /** The folder currently chosen, if any. */
  folder(): string | null {
    try {
      return getMailFolder(this.options.database, this.options.folderFallback)
    } catch {
      return null
    }
  }

  /** Saves the user's folder choice and checks it right away. */
  async setFolder(raw: string | null): Promise<MailStatus> {
    const folder = normalizeMailFolder(raw)
    setSetting(this.options.database, MAIL_FOLDER_SETTING_KEY, folder ?? '')
    return this.poll()
  }

  /** One pass; concurrent callers share it instead of starting a second. */
  poll(): Promise<MailStatus> {
    if (this.inFlight !== null) return this.inFlight
    this.inFlight = this.runOnce().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  /** Marks one mail thread handled and its inbox line read. */
  markHandled(itemId: string): boolean {
    const item = findInboxItem(this.options.database, itemId)
    if (item === null) return false
    markHandled(this.options.database, item.source, () => Math.floor(this.options.clock() / 1000))
    markInboxItemRead(this.options.database, item.id)
    return true
  }

  private async runOnce(): Promise<MailStatus> {
    let folder: string | null = null
    try {
      folder = this.folder()
    } catch {
      folder = null
    }
    const checkedAt = this.options.clock()

    if (folder === null) {
      return this.record({
        ...emptyMailStatus(),
        checkedAt,
      })
    }

    try {
      const read = readMailFolderReported(folder)
      const threaded = withThreads(read.messages)
      const latest = latestByThread(threaded)
      const handledThreads = handled(this.options.database)
      const counts = new Map<string, number>()
      for (const message of threaded) {
        const key = threadKey(message.thread)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      let filed = 0
      for (const [thread, message] of latest) {
        const key = threadKey(thread)
        if (handledThreads.has(thread) || handledThreads.has(key)) continue
        const count = counts.get(key) ?? 1
        const result: MailItemUpsert = upsertMailThreadItem(this.options.database, {
          id: mailThreadItemId(thread),
          title: message.subject.trim() || '(no subject)',
          body: `${message.sender.trim() || 'An unknown sender'} · ${count === 1 ? '1 message' : `${count} messages`}${message.dateTs > 0 ? '' : ' · undated'}`,
          source: key,
          receivedAt: message.dateTs > 0 ? Math.round(message.dateTs * 1000) : 0,
        })
        if (result !== 'unchanged') filed += 1
      }
      const status = this.record({
        state: 'watching',
        folder,
        checkedAt,
        messages: read.messages.length,
        unparsed: read.unparsed,
        filed,
        lastError: '',
      })
      if (filed > 0) this.options.onChanged?.()
      return status
    } catch (error) {
      const mailError = asMailFolderError(error)
      return this.record({
        state: 'error',
        folder,
        checkedAt,
        messages: 0,
        unparsed: 0,
        filed: 0,
        lastError: mailError.message,
      })
    }
  }

  private record(status: MailStatus): MailStatus {
    this.lastStatus = status
    try {
      writeStatusFile(this.statusPath, status)
    } catch {
      // A status write failure must never turn a pass into a crash.
    }
    return status
  }
}
