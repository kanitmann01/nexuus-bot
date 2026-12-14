import { randomUUID } from 'node:crypto'
import {
  INBOX_CARD_INSTRUCTION_MAX,
  INBOX_CARD_META_MAX_BYTES,
  type InboxCard,
  type InboxCardActionData,
  type InboxCardsData,
} from '../../shared/inbox-cards'
import type { ActivityRecorder } from '../activity/activity-store'
import { recordSafely } from '../activity/activity-store'
import type { DatabaseHandle } from '../database/database'
import {
  markLookedAt,
  readLastLookedAt,
  spendNotification,
  tomorrowMorning,
} from './inbox-card-budget'
import {
  createDefaultCardHandlers,
  type InboxCardHandler,
  resolveCardHandler,
} from './inbox-card-handlers'
import {
  cardBoundsProblem,
  DISMISS_RESTORE_WINDOW_MS,
  deleteCardsByIds,
  draftBoundsProblem,
  findByDedupeKey,
  findByDedupeKeyAnyStatus,
  findCard,
  type InboxCardRecord,
  type InboxCardSqlite,
  insertCard,
  listDismissedCards,
  listPendingNotificationCards,
  listWaitingCards,
  type NewInboxCard,
  pruneExpiredDismissed,
  serializeMeta,
} from './inbox-card-store'

const NEW_SINCE_CAP = 999

export type AddCardResult =
  | { readonly outcome: 'added'; readonly card: InboxCard }
  | { readonly outcome: 'existing'; readonly card: InboxCard }
  | { readonly outcome: 'invalid'; readonly reason: string }

export interface InboxCardsApi {
  list(): InboxCardsData
  /** Advances the last-looked watermark after a new-since count was displayed. */
  acknowledgeLooked(): void
  /**
   * Inserts a batch and runs `recordIds` inside the same transaction, so the
   * recorded ids and any flags the caller writes there commit or roll back
   * together with the cards. Used by the sample producer.
   */
  seedBatch(
    inputs: readonly NewInboxCard[],
    recordIds: (ids: readonly string[]) => void,
  ): readonly InboxCard[]
  add(input: NewInboxCard): AddCardResult
  addBatch(inputs: readonly NewInboxCard[]): readonly InboxCard[]
  /** Any card with this dedupe key, dismissed and accepted included, if any. */
  findByDedupeKeyAnyStatus(dedupeKey: string): InboxCard | null
  accept(id: string): InboxCardActionData
  dismiss(id: string): InboxCardActionData
  edit(id: string, draft: string): InboxCardActionData
  snooze(id: string, until: 'hour' | 'morning'): InboxCardActionData
  moreInfo(id: string, instruction: string): InboxCardActionData
  restore(id: string): InboxCardActionData
  deleteByIds(ids: readonly string[]): number
}

export interface InboxCardsOptions {
  readonly activity?: ActivityRecorder | undefined
  readonly now?: (() => Date) | undefined
  readonly handlers?: ReadonlyMap<string, InboxCardHandler> | undefined
}

type Sqlite = Pick<DatabaseHandle, 'sqlite'>['sqlite'] & InboxCardSqlite

const isNew = (card: InboxCardRecord): boolean =>
  card.status === 'waiting' && card.notifiedAt !== null

const toView = (
  card: InboxCardRecord,
  handlers: ReadonlyMap<string, InboxCardHandler>,
): InboxCard => {
  const handler = resolveCardHandler(handlers, card.kind)
  return {
    id: card.id,
    kind: card.kind,
    origin: card.origin,
    title: card.title,
    body: card.body,
    actionLabel: card.actionLabel,
    status: card.status,
    createdAt: card.createdAt,
    windowHours: card.windowHours,
    notifiedAt: card.notifiedAt,
    dismissedAt: card.dismissedAt,
    acceptedAt: card.acceptedAt,
    draft: card.draft,
    snoozedUntil: card.snoozedUntil,
    dedupeKey: card.dedupeKey,
    meta: { ...card.meta },
    isNew: isNew(card),
    editable: handler.editable,
    primaryHref: handler.primaryHref?.(card) ?? null,
  }
}

const mustResult = (result: InboxCardActionData | null): InboxCardActionData => {
  if (result === null) throw new Error('The suggestion card action produced no outcome.')
  return result
}

const outcome = (
  kind: InboxCardActionData['outcome'],
  card: InboxCard | null,
  reason: string | null,
): InboxCardActionData => ({ outcome: kind, card, reason })

/**
 * The card lifecycle service. Decide-plus-spend and decide-plus-feedback each
 * commit in one synchronous transaction; activity rows are recorded after the
 * commit (the recorder never rolls a decision back). Accept and dismiss write
 * exactly one feedback row and no activity decision row, so the trail shows
 * one Decision per press. Card ids are random and content-free.
 */
export const createInboxCardsApi = (
  database: Pick<DatabaseHandle, 'sqlite'>,
  options: InboxCardsOptions = {},
): InboxCardsApi => {
  const sqlite = database.sqlite as Sqlite
  const now = options.now ?? (() => new Date())
  const handlers = options.handlers ?? createDefaultCardHandlers()
  const activity = options.activity
  const view = (card: InboxCardRecord): InboxCard => toView(card, handlers)
  const recordActivity = (
    action: string,
    card: InboxCardRecord,
    status: string,
    routine = false,
    ts?: number,
  ): void => {
    recordSafely(activity, {
      kind: 'Agent',
      action,
      target: card.id,
      status,
      detailCode: card.kind,
      routine,
      ...(ts === undefined ? {} : { ts }),
    })
  }

  const recordDecision = (
    kind: 'accepted' | 'dismissed',
    card: InboxCardRecord,
    nowMs: number,
  ): void => {
    sqlite
      .prepare(
        `INSERT INTO feedback_events (id, kind, action, item_id, proposal_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), kind, `card.${card.kind}`, card.id, card.id, nowMs)
  }

  const notifyPending = (at: Date): void => {
    const pending = listPendingNotificationCards(sqlite, at.getTime())
    if (pending.length > 0)
      spendNotification(
        sqlite,
        pending.map((card) => card.id),
        at,
      )
  }

  const api: InboxCardsApi = {
    list: () => {
      const at = now()
      const nowMs = at.getTime()
      const returned: InboxCardRecord[] = []
      let newSinceLooked = 0
      let waiting: InboxCardRecord[] = []
      let dismissed: InboxCardRecord[] = []
      sqlite.transaction(() => {
        pruneExpiredDismissed(sqlite, nowMs)
        const due = sqlite
          .prepare(
            `SELECT id FROM inbox_cards
             WHERE status = 'waiting' AND snoozed_until IS NOT NULL AND snoozed_until <= ?`,
          )
          .all(nowMs) as { readonly id: string }[]
        for (const row of due) {
          sqlite.prepare('UPDATE inbox_cards SET snoozed_until = NULL WHERE id = ?').run(row.id)
          const card = findCard(sqlite, row.id)
          if (card !== null) returned.push(card)
        }
        notifyPending(at)
        const lastSeen = readLastLookedAt(sqlite)
        const row = sqlite
          .prepare(
            `SELECT count(*) AS count FROM inbox_cards
             WHERE status = 'waiting' AND notified_at IS NOT NULL AND created_at > ?`,
          )
          .get(lastSeen) as { readonly count: number }
        newSinceLooked = Math.min(row.count, NEW_SINCE_CAP)
        // The watermark is NOT advanced here: the read path must stay
        // idempotent so a discarded first read cannot consume the count.
        // The renderer acknowledges through acknowledgeLooked once shown.
        waiting = listWaitingCards(sqlite, nowMs)
        dismissed = listDismissedCards(sqlite)
      })()
      for (const card of returned) {
        recordActivity('card-snooze-returned', card, 'waiting', true, nowMs)
      }
      return {
        waiting: waiting.map(view),
        dismissed: dismissed.map(view),
        newSinceLooked,
      }
    },

    add: (input) => {
      const problem = cardBoundsProblem(input)
      if (problem !== null) return { outcome: 'invalid', reason: problem }
      const at = now()
      let stored: InboxCardRecord | null = null
      let existing = false
      sqlite.transaction(() => {
        if (input.dedupeKey) {
          const found = findByDedupeKey(sqlite, input.dedupeKey)
          if (found !== null) {
            stored = found
            existing = true
            return
          }
        }
        stored = insertCard(sqlite, input, at.getTime())
        notifyPending(at)
        const refreshed = findCard(sqlite, stored.id)
        if (refreshed !== null) stored = refreshed
      })()
      if (stored === null)
        return { outcome: 'invalid', reason: 'That suggestion could not be saved.' }
      const card = stored as InboxCardRecord
      if (existing) return { outcome: 'existing', card: view(card) }
      recordActivity('card-added', card, 'waiting', false, at.getTime())
      return { outcome: 'added', card: view(card) }
    },

    addBatch: (inputs) => {
      const at = now()
      const added: InboxCardRecord[] = []
      sqlite.transaction(() => {
        for (const input of inputs) {
          if (cardBoundsProblem(input) !== null) continue
          if (input.dedupeKey) {
            const found = findByDedupeKey(sqlite, input.dedupeKey)
            if (found !== null) {
              if (!added.some((card) => card.id === found.id)) added.push(found)
              continue
            }
          }
          added.push(insertCard(sqlite, input, at.getTime()))
        }
        notifyPending(at)
      })()
      const views: InboxCard[] = []
      for (const card of added) {
        const refreshed = findCard(sqlite, card.id) ?? card
        views.push(view(refreshed))
        recordActivity('card-added', refreshed, 'waiting', false, at.getTime())
      }
      return views
    },

    findByDedupeKeyAnyStatus: (dedupeKey) => {
      const found = findByDedupeKeyAnyStatus(sqlite, dedupeKey)
      return found === null ? null : view(found)
    },

    acknowledgeLooked: () => {
      const at = now()
      sqlite.transaction(() => {
        markLookedAt(sqlite, at.getTime())
      })()
    },

    seedBatch: (inputs, recordIds) => {
      const at = now()
      const added: InboxCardRecord[] = []
      sqlite.transaction(() => {
        for (const input of inputs) {
          const problem = cardBoundsProblem(input)
          // Strict: one unstorable card rolls the whole seed back, ids included.
          if (problem !== null) throw new Error(problem)
          if (input.dedupeKey) {
            const found = findByDedupeKey(sqlite, input.dedupeKey)
            if (found !== null) {
              if (!added.some((card) => card.id === found.id)) added.push(found)
              continue
            }
          }
          added.push(insertCard(sqlite, input, at.getTime()))
        }
        notifyPending(at)
        // Inside the same transaction: the recording writes commit or roll
        // back together with the inserts above.
        recordIds(added.map((card) => card.id))
      })()
      const views: InboxCard[] = []
      for (const card of added) {
        const refreshed = findCard(sqlite, card.id) ?? card
        views.push(view(refreshed))
        recordActivity('card-added', refreshed, 'waiting', false, at.getTime())
      }
      return views
    },

    accept: (id) => {
      const at = now()
      let result: InboxCardActionData | null = null
      const afterBox: { card: InboxCardRecord | null } = { card: null }
      sqlite.transaction(() => {
        const card = findCard(sqlite, id)
        if (card === null) {
          result = outcome('not-found', null, 'That suggestion is no longer there.')
          return
        }
        if (card.status !== 'waiting') {
          result = outcome(
            'already-decided',
            view(card),
            'That suggestion has already been decided.',
          )
          return
        }
        const handler = resolveCardHandler(handlers, card.kind)
        const gate = handler.beforeAccept?.(card)
        if (gate !== undefined && !gate.ok) {
          result = outcome('refused', view(card), gate.reason)
          return
        }
        sqlite
          .prepare(
            `UPDATE inbox_cards SET status = 'accepted', accepted_at = ?, snoozed_until = NULL WHERE id = ?`,
          )
          .run(at.getTime(), id)
        recordDecision('accepted', card, at.getTime())
        const updated = findCard(sqlite, id) as InboxCardRecord
        afterBox.card = card
        result = outcome('decided', view(updated), null)
      })()
      if (afterBox.card !== null) {
        const decided = afterBox.card
        try {
          resolveCardHandler(handlers, decided.kind).afterAccept?.(decided)
        } catch (error) {
          console.error('Inbox card afterAccept handler failed', error)
        }
      }
      return mustResult(result)
    },

    dismiss: (id) => {
      const at = now()
      let result: InboxCardActionData | null = null
      const dismissBox: { card: InboxCardRecord | null } = { card: null }
      sqlite.transaction(() => {
        const card = findCard(sqlite, id)
        if (card === null) {
          result = outcome('not-found', null, 'That suggestion is no longer there.')
          return
        }
        if (card.status !== 'waiting') {
          result = outcome(
            'already-decided',
            view(card),
            'That suggestion has already been decided.',
          )
          return
        }
        const gate = resolveCardHandler(handlers, card.kind).beforeDismiss?.(card)
        if (gate !== undefined && !gate.ok) {
          result = outcome('refused', view(card), gate.reason)
          return
        }
        sqlite
          .prepare(
            `UPDATE inbox_cards SET status = 'dismissed', dismissed_at = ?, snoozed_until = NULL WHERE id = ?`,
          )
          .run(at.getTime(), id)
        recordDecision('dismissed', card, at.getTime())
        const updated = findCard(sqlite, id) as InboxCardRecord
        dismissBox.card = card
        result = outcome('decided', view(updated), null)
      })()
      if (dismissBox.card !== null) {
        const decided = dismissBox.card
        try {
          resolveCardHandler(handlers, decided.kind).afterDismiss?.(decided)
        } catch (error) {
          console.error('Inbox card afterDismiss handler failed', error)
        }
      }
      return mustResult(result)
    },

    edit: (id, draft) => {
      const problem = draftBoundsProblem(draft)
      if (problem !== null) {
        const card = findCard(sqlite, id)
        return outcome('refused', card === null ? null : view(card), problem)
      }
      let result: InboxCardActionData | null = null
      sqlite.transaction(() => {
        const card = findCard(sqlite, id)
        if (card === null) {
          result = outcome('not-found', null, 'That suggestion is no longer there.')
          return
        }
        if (card.status !== 'waiting') {
          result = outcome(
            'already-decided',
            view(card),
            'That suggestion has already been decided.',
          )
          return
        }
        if (!resolveCardHandler(handlers, card.kind).editable) {
          result = outcome('refused', view(card), 'This suggestion cannot be edited.')
          return
        }
        sqlite.prepare('UPDATE inbox_cards SET draft = ? WHERE id = ?').run(draft, id)
        const updated = findCard(sqlite, id) as InboxCardRecord
        result = outcome('edited', view(updated), null)
      })()
      return mustResult(result)
    },

    snooze: (id, until) => {
      const at = now()
      const targetMs = until === 'hour' ? at.getTime() + 3_600_000 : tomorrowMorning(at).getTime()
      let result: InboxCardActionData | null = null
      const snoozeBox: { card: InboxCardRecord | null } = { card: null }
      sqlite.transaction(() => {
        const card = findCard(sqlite, id)
        if (card === null) {
          result = outcome('not-found', null, 'That suggestion is no longer there.')
          return
        }
        if (card.status !== 'waiting') {
          result = outcome(
            'already-decided',
            view(card),
            'That suggestion has already been decided.',
          )
          return
        }
        sqlite.prepare('UPDATE inbox_cards SET snoozed_until = ? WHERE id = ?').run(targetMs, id)
        snoozeBox.card = card
        const updated = findCard(sqlite, id) as InboxCardRecord
        result = outcome('snoozed', view(updated), null)
      })()
      if (snoozeBox.card !== null) {
        recordActivity('card-snoozed', snoozeBox.card, 'snoozed', false, at.getTime())
      }
      return mustResult(result)
    },

    moreInfo: (id, instruction) => {
      const trimmed = instruction.trim()
      if (trimmed.length === 0 || trimmed.length > INBOX_CARD_INSTRUCTION_MAX) {
        const card = findCard(sqlite, id)
        return outcome(
          'refused',
          card === null ? null : view(card),
          'Tell me what more you want to know, in a short note.',
        )
      }
      let result: InboxCardActionData | null = null
      sqlite.transaction(() => {
        const card = findCard(sqlite, id)
        if (card === null) {
          result = outcome('not-found', null, 'That suggestion is no longer there.')
          return
        }
        if (card.status !== 'waiting') {
          result = outcome(
            'already-decided',
            view(card),
            'That suggestion has already been decided.',
          )
          return
        }
        const meta: Record<string, unknown> = { ...card.meta, moreInfoInstruction: trimmed }
        if (new TextEncoder().encode(serializeMeta(meta)).length > INBOX_CARD_META_MAX_BYTES) {
          result = outcome(
            'refused',
            view(card),
            'That note is too long to save on this suggestion.',
          )
          return
        }
        sqlite
          .prepare('UPDATE inbox_cards SET meta = ?, snoozed_until = NULL WHERE id = ?')
          .run(serializeMeta(meta), id)
        const updated = findCard(sqlite, id) as InboxCardRecord
        result = outcome('more-info', view(updated), null)
      })()
      return mustResult(result)
    },

    restore: (id) => {
      const at = now()
      const nowMs = at.getTime()
      let result: InboxCardActionData | null = null
      const restoreBox: { card: InboxCardRecord | null } = { card: null }
      sqlite.transaction(() => {
        const card = findCard(sqlite, id)
        if (card === null) {
          pruneExpiredDismissed(sqlite, nowMs)
          result = outcome('gone', null, 'That suggestion is gone.')
          return
        }
        if (card.status === 'dismissed') {
          const dismissedAt = card.dismissedAt ?? nowMs
          if (dismissedAt < nowMs - DISMISS_RESTORE_WINDOW_MS) {
            sqlite.prepare('DELETE FROM inbox_cards WHERE id = ?').run(id)
            result = outcome('gone', null, 'That suggestion is gone.')
            return
          }
          sqlite
            .prepare(
              `UPDATE inbox_cards SET status = 'waiting', dismissed_at = NULL, snoozed_until = NULL WHERE id = ?`,
            )
            .run(id)
          restoreBox.card = card
          const updated = findCard(sqlite, id) as InboxCardRecord
          result = outcome('restored', view(updated), null)
          return
        }
        if (card.status === 'waiting') {
          result = outcome('refused', view(card), 'This suggestion is not dismissed.')
          return
        }
        result = outcome(
          'already-decided',
          view(card),
          'That suggestion has already been accepted.',
        )
      })()
      if (restoreBox.card !== null) {
        recordActivity('card-restored', restoreBox.card, 'waiting', false, nowMs)
      }
      return mustResult(result)
    },

    deleteByIds: (ids) => {
      let removed = 0
      sqlite.transaction(() => {
        removed = deleteCardsByIds(sqlite, ids)
      })()
      return removed
    },
  }
  return api
}
