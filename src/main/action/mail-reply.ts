import { isMailThreadItemId } from '../../shared/mail'
import type { DatabaseHandle } from '../database/database'
import { findInboxItem } from '../database/inbox-repository'
import { getMailFolder } from '../database/settings-repository'
import {
  latestByThread,
  MailFolderError,
  type MailMessage,
  readMailFolderReported,
  withThreads,
} from '../mail/mail-core'

/**
 * Copy and paste hand off for a proposed reply: resolve the recipient and
 * subject from the thread headers only, and record the receipt for a send or
 * reply approval. The app never sends mail and never opens a compose window;
 * approving only reveals text the owner copies into Outlook. Headers only:
 * the mail folder read stops at the header block, so no body is read here.
 */

/** What a reply is addressed to: the newest message of the thread. */
export interface ReplyTarget {
  readonly to: string
  readonly subject: string
}

export interface MailPrepareReceipt {
  readonly proposalId: string
  readonly action: 'mail.send' | 'mail.reply'
  readonly itemId?: string | undefined
  readonly executedAt: Date
}

type MailPrepareDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

/** The thread key the mail watch stores as an inbox row's source. */
const threadKey = (thread: string): string => thread.trim() || '(no subject)'

/** The one refusal inside the prepare transaction; identity, never message text. */
class RefusedMailPrepare extends Error {}
const refusedMailPrepare = new RefusedMailPrepare('mail prepare execution refused')

/**
 * One synchronous transaction: refuse when the proposal already has a receipt,
 * refuse a reply whose inbox thread is gone (read or unread both count, with
 * the mail-thread prefix), otherwise insert the receipt. The receipt item_id
 * is the thread id for a reply and the literal mail.send for a send, so no
 * body text is copied into the receipt row.
 */
export const executeMailPrepare = (
  database: MailPrepareDatabase,
  receipt: MailPrepareReceipt,
): 'executed' | 'unavailable' => {
  const { sqlite } = database
  const findReceipt = sqlite.prepare('SELECT 1 FROM action_receipts WHERE proposal_id = ?')
  const insertReceipt = sqlite.prepare(
    'INSERT INTO action_receipts (proposal_id, item_id, executed_at) VALUES (?, ?, ?)',
  )
  try {
    return sqlite.transaction((): 'executed' | 'unavailable' => {
      if (findReceipt.get(receipt.proposalId) !== undefined) return 'unavailable'
      let itemId: string
      if (receipt.action === 'mail.reply') {
        if (receipt.itemId === undefined) throw refusedMailPrepare
        const item = findInboxItem(database, receipt.itemId)
        if (item === null || !isMailThreadItemId(item.id)) throw refusedMailPrepare
        itemId = receipt.itemId
      } else {
        itemId = 'mail.send'
      }
      insertReceipt.run(receipt.proposalId, itemId, receipt.executedAt.getTime())
      return 'executed'
    })()
  } catch (error) {
    if (error === refusedMailPrepare) return 'unavailable'
    throw error
  }
}

/**
 * The recipient and subject of a reply to one inbox mail line. Mail headers
 * are never stored in SQLite, so the watched folder is read again: the newest
 * message of the row's thread supplies the sender. Null when the item is gone,
 * not a mail line, has no folder, or the thread left the folder; the stored
 * thread key already had any Re: stripped, so one prefix is added back.
 */
export const resolveReplyTarget = (
  database: Pick<DatabaseHandle, 'orm'>,
  itemId: string,
  env: NodeJS.ProcessEnv = process.env,
): ReplyTarget | null => {
  const item = findInboxItem(database, itemId)
  if (item === null || !isMailThreadItemId(item.id)) return null
  const folder = getMailFolder(database, undefined, env)
  if (folder === null) return null
  let messages: MailMessage[]
  try {
    messages = withThreads(readMailFolderReported(folder).messages)
  } catch (error) {
    if (error instanceof MailFolderError) return null
    throw error
  }
  let message: MailMessage | undefined
  for (const [thread, newest] of latestByThread(messages)) {
    if (threadKey(thread) === item.source) message = newest
  }
  if (message === undefined) return null
  return { to: message.sender, subject: `Re: ${item.source}` }
}
