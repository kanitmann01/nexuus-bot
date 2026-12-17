import { randomUUID } from 'node:crypto'
import {
  INBOX_CARD_NEW_CAP,
  type InboxCardSeenReceipt,
  type InboxCardsData,
  inboxCardSeenReceiptSchema,
} from '../../shared/inbox-cards'
import type { InboxCardSqlite } from './inbox-card-store'

export const unreadInboxCardIds = (sqlite: InboxCardSqlite): string[] =>
  (
    sqlite
      .prepare(
        `SELECT id FROM inbox_cards
         WHERE status = 'waiting' AND notified_at IS NOT NULL AND seen_in_count = 0
         ORDER BY created_at ASC, id ASC LIMIT ?`,
      )
      .all(INBOX_CARD_NEW_CAP + 1) as { readonly id: string }[]
  ).map((row) => row.id)

interface IssuedReceipt {
  readonly receipt: InboxCardSeenReceipt
  readonly ids: readonly string[]
}

export function createInboxLookReceipts(sqlite: InboxCardSqlite) {
  let issued = new WeakMap<object, IssuedReceipt>()

  return {
    issue(owner: object, ids: readonly string[]): InboxCardsData['newSinceLooked'] {
      if (ids.length === 0) {
        issued.delete(owner)
        return null
      }
      const receipt = inboxCardSeenReceiptSchema.parse(randomUUID())
      const visible = ids.slice(0, INBOX_CARD_NEW_CAP)
      issued.set(owner, { receipt, ids: visible })
      return { count: visible.length, more: ids.length > visible.length, receipt }
    },
    acknowledge(owner: object, receipt: InboxCardSeenReceipt): boolean {
      const active = issued.get(owner)
      if (!active || active.receipt !== receipt) return false
      const mark = sqlite.prepare(
        'UPDATE inbox_cards SET seen_in_count = 1 WHERE id = ? AND notified_at IS NOT NULL AND seen_in_count = 0',
      )
      sqlite.transaction(() => {
        for (const id of active.ids) mark.run(id)
      })()
      issued.delete(owner)
      return true
    },
    retire(): void {
      issued = new WeakMap()
    },
  }
}
