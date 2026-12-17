import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mailStatusSchema } from '../../shared/ipc-contract'
import type { MailStatus } from '../../shared/mail'
import { emptyMailStatus, isMailThreadItemId, MAIL_THREAD_ITEM_PREFIX } from '../../shared/mail'
import { type ActivityRecorder, hashedThreadId, recordSafely } from '../activity/activity-store'
import type { DatabaseHandle } from '../database/database'
import {
  type ActionExecution,
  type ActionReceipt,
  deleteInboxItem,
  findInboxItem,
  listInboxItems,
  type MailItemUpsert,
  markInboxItemRead,
  pruneMailThreadItems,
  upsertMailThreadItem,
} from '../database/inbox-repository'
import {
  getMailFolder,
  getMailSelfAddress,
  hasMailFolderChoice,
  MAIL_DISCONNECTED_SETTING_KEY,
  MAIL_FOLDER_SETTING_KEY,
  setSetting,
} from '../database/settings-repository'
import { isSampleDataSource } from '../sample-desk'
import type { MailThreadRef } from './mail-card-handlers'
import {
  asMailFolderError,
  latestByThread,
  normalizeMailFolder,
  readMailFolderReported,
  withThreads,
} from './mail-core'
import {
  buildMailCardInputs,
  hasObservedOutbound,
  type MailCardFiler,
  sha256Hex,
} from './mail-follow-through'
import { handled, isHandled, markHandled } from './mail-store'

/** Only the ORM and the synchronous connection are needed. */
export type MailDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

/** Where the last check's outcome is kept; it is not a database row. */
export const MAIL_STATUS_FILE = 'mail-status.json'

const threadKey = (thread: string): string => thread.trim() || '(no subject)'

/** The one refusal inside the mail-file transaction; identity, never message text. */
class RefusedMailFile extends Error {}
const refusedMailFile = new RefusedMailFile('mail file execution refused')

/**
 * Executes one approved `mail.file` proposal: the receipted twin of the
 * Inbox's Mark handled button. One synchronous transaction inserts the unique
 * receipt, marks the thread handled, and retires the inbox line. A duplicate
 * receipt or a missing (or non-mail) target rolls the whole transaction back
 * and reports `unavailable`; an unexpected database error is rethrown.
 */
export const executeMailFile = (
  database: MailDatabase & Pick<DatabaseHandle, 'sqlite'>,
  receipt: ActionReceipt,
): ActionExecution => {
  const { sqlite } = database
  const findReceipt = sqlite.prepare('SELECT 1 FROM action_receipts WHERE proposal_id = ?')
  const insertReceipt = sqlite.prepare(
    'INSERT INTO action_receipts (proposal_id, item_id, executed_at) VALUES (?, ?, ?)',
  )
  try {
    return sqlite.transaction((): ActionExecution => {
      if (findReceipt.get(receipt.proposalId) !== undefined) return 'unavailable'
      const item = findInboxItem(database, receipt.itemId)
      if (item === null || !isMailThreadItemId(item.id)) throw refusedMailFile
      insertReceipt.run(receipt.proposalId, receipt.itemId, receipt.executedAt.getTime())
      markHandled(database, item.source, () => Math.floor(receipt.executedAt.getTime() / 1000))
      markInboxItemRead(database, item.id)
      deleteInboxItem(database, item.id)
      return 'executed'
    })()
  } catch (error) {
    if (error === refusedMailFile) return 'unavailable'
    throw error
  }
}

/** The inbox id one mail thread owns, stable across polls. */
export const mailThreadItemId = (thread: string): string =>
  `${MAIL_THREAD_ITEM_PREFIX}${threadKey(thread)}`

const readStatusFile = (path: string): MailStatus => {
  try {
    const parsed = mailStatusSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
    return parsed.success ? parsed.data : emptyMailStatus()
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
  /** Called after every pass so the UI never shows a stale status. */
  readonly onChanged?: () => void
  /** Overrides the OneDrive default; tests pass null to stay hermetic. */
  readonly folderFallback?: string | null | undefined
  /** The environment the folder default is read from; injectable for tests. */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Trail recorder: counts and opaque thread digests only, never a subject or body. */
  readonly activity?: ActivityRecorder | undefined
  /** Files digest/follow-up cards after a poll; absent means mail lines only. */
  readonly fileMailCards?: MailCardFiler | undefined
  /**
   * The folder the desk currently reads, so sample suppression can ask the
   * existing `isSampleDataSource` check with the real path at filing time.
   */
  readonly dataSourcePath?: (() => string | null | undefined) | undefined
}

/** What Mail Settings needs to state the waiting-on-you gate honestly. */
export interface MailFollowUpState {
  readonly selfAddress: string
  readonly observedOutbound: boolean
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
  private lastObservedOutbound = false

  constructor(private readonly options: MailWatchOptions) {
    this.statusPath = join(options.dataDirectory, MAIL_STATUS_FILE)
    this.lastStatus = readStatusFile(this.statusPath)
  }

  /** The last outcome this process saw, or the persisted one at startup. */
  status(): MailStatus {
    return this.lastStatus
  }

  /** The folder currently watched: the stored choice, an override, or OneDrive. */
  folder(): string | null {
    try {
      return getMailFolder(this.options.database, this.options.folderFallback, this.options.env)
    } catch {
      return null
    }
  }

  /** Saves the user's folder choice and checks it right away. */
  async setFolder(raw: string | null): Promise<MailStatus> {
    const folder = normalizeMailFolder(raw)
    this.options.database.orm.transaction((orm) => {
      setSetting({ orm }, MAIL_FOLDER_SETTING_KEY, folder ?? '')
      setSetting({ orm }, MAIL_DISCONNECTED_SETTING_KEY, folder === null ? '1' : '0')
    })
    // A pass already reading the old folder must settle before the new one is
    // read, or the status right after a change would describe the old folder.
    while (this.inFlight !== null) {
      try {
        await this.inFlight
      } catch {
        // runOnce never rejects; this is only belt and braces.
      }
    }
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

  /**
   * Marks one thread handled by name and retires its inbox line, for the
   * follow-up card's before-effects. Idempotent: an already-handled thread
   * is a success with no second marker and no second activity row, so a
   * decision replayed after a restart still ends the nagging exactly once.
   *
   * The marker, the line retirement and the activity row run inside one
   * transaction. Called from a card before-effect that transaction is
   * nested (a savepoint inside the decision transaction), so a failure
   * after the marker insert rolls the marker back too: the card stays
   * waiting because the mark failed, and a retry redoes the whole mark
   * instead of seeing the marker and skipping the line and the row.
   */
  markThreadHandled(thread: string): boolean {
    const key = threadKey(thread)
    const database = this.options.database
    try {
      return database.sqlite.transaction((): boolean => {
        if (isHandled(database, key) || isHandled(database, thread)) {
          return true
        }
        markHandled(database, key, () => Math.floor(this.options.clock() / 1000))
        for (const id of new Set([mailThreadItemId(key), mailThreadItemId(thread)])) {
          const item = findInboxItem(database, id)
          if (item !== null) {
            markInboxItemRead(database, item.id)
            deleteInboxItem(database, item.id)
          }
        }
        recordSafely(this.options.activity, {
          kind: 'Mail',
          action: 'handled',
          target: hashedThreadId(key),
          status: 'ok',
        })
        return true
      })()
    } catch {
      return false
    }
  }

  /**
   * Marks the thread a follow-up card names handled. The full thread name
   * is trusted only when it agrees with the card's thread hash (or no hash
   * was stored); a hash-only card, filed because the thread name did not
   * fit the meta cap, resolves the thread through the handled markers and
   * the live mail inbox lines, whose sources carry the full thread key.
   * A hash that matches neither cannot be marked and refuses, exactly as
   * an unnamed card does.
   */
  markThreadHandledRef(ref: MailThreadRef): boolean {
    const thread = ref.thread !== undefined && ref.thread.trim() !== '' ? ref.thread : undefined
    const threadHash =
      ref.threadHash !== undefined && /^[0-9a-f]{64}$/.test(ref.threadHash)
        ? ref.threadHash
        : undefined
    try {
      if (
        thread !== undefined &&
        (threadHash === undefined ||
          sha256Hex(threadKey(thread)) === threadHash ||
          sha256Hex(thread) === threadHash)
      ) {
        return this.markThreadHandled(thread)
      }
      if (threadHash === undefined) return false
      for (const marker of handled(this.options.database)) {
        if (sha256Hex(marker) === threadHash || sha256Hex(threadKey(marker)) === threadHash) {
          return true
        }
      }
      for (const item of listInboxItems(this.options.database)) {
        if (isMailThreadItemId(item.id) && sha256Hex(threadKey(item.source)) === threadHash) {
          return this.markThreadHandled(item.source)
        }
      }
      return false
    } catch {
      return false
    }
  }

  /** The current gate inputs: the stored self address and the last poll's outbound sighting. */
  followUpState(): MailFollowUpState {
    let selfAddress = ''
    try {
      selfAddress = getMailSelfAddress(this.options.database)
    } catch {
      selfAddress = ''
    }
    return { selfAddress, observedOutbound: this.lastObservedOutbound }
  }

  private isSampleDesk(): boolean {
    const path = this.options.dataSourcePath?.()
    if (path === null || path === undefined || path === '') return false
    try {
      return isSampleDataSource(this.options.database, path)
    } catch {
      return false
    }
  }

  /**
   * Marks one mail thread handled and retires its inbox line.
   *
   * The marker is deliberately durable - one small row per thread the user ever
   * handled - so handled mail never comes back on a later poll. The line is
   * deleted rather than left read, so a second press has nothing to act on.
   */
  markHandled(itemId: string): boolean {
    const item = findInboxItem(this.options.database, itemId)
    if (item === null) return false
    markHandled(this.options.database, item.source, () => Math.floor(this.options.clock() / 1000))
    markInboxItemRead(this.options.database, item.id)
    deleteInboxItem(this.options.database, item.id)
    recordSafely(this.options.activity, {
      kind: 'Mail',
      action: 'handled',
      target: hashedThreadId(item.source),
      status: 'ok',
    })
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
      this.lastObservedOutbound = false
      return this.record({
        ...emptyMailStatus(),
        checkedAt,
      })
    }

    const explicit = hasMailFolderChoice(this.options.database, this.options.env)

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
      // A thread that left the folder must not keep a line forever. Handled
      // markers stay by design, so a returning thread is still suppressed.
      pruneMailThreadItems(
        this.options.database,
        new Set([...latest.keys()].map((thread) => mailThreadItemId(thread))),
        MAIL_THREAD_ITEM_PREFIX,
      )
      // Follow-through cards ride this poll (SourceWatch owns the cadence; no
      // second timer). A card failure must never turn a good mail pass into
      // an error state: the next poll retries against the same dedupe keys.
      const selfAddress = this.followUpState().selfAddress
      this.lastObservedOutbound = hasObservedOutbound(threaded, selfAddress)
      if (this.options.fileMailCards && !this.isSampleDesk()) {
        try {
          const inputs = buildMailCardInputs({
            messages: threaded,
            handledThreads,
            nowMs: checkedAt,
            selfAddress,
          })
          if (inputs.length > 0) this.options.fileMailCards.fileCards(inputs)
        } catch {
          // Retried next poll; mail lines and status already landed above.
        }
      }
      return this.record({
        state: 'watching',
        folder,
        checkedAt,
        messages: read.messages.length,
        unparsed: read.unparsed,
        filed,
        lastError: '',
      })
    } catch (error) {
      this.lastObservedOutbound = false
      const mailError = asMailFolderError(error)
      // The OneDrive default may simply not exist yet: that is the waiting
      // state, not a red error. A folder the user chose must be readable.
      if (!explicit && (mailError.code === 'not_found' || mailError.code === 'not_a_directory')) {
        return this.record({ ...emptyMailStatus(), checkedAt })
      }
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
    // One routine poll row per pass: counts only, and never the folder path,
    // a subject, a sender or a body. Filings ride along as the filed count.
    recordSafely(this.options.activity, {
      kind: 'Mail',
      action: 'poll',
      target: 'mail folder',
      status: status.state,
      detailCode: `messages=${status.messages},filed=${status.filed},unparsed=${status.unparsed}`,
      routine: true,
    })
    this.options.onChanged?.()
    return status
  }
}
