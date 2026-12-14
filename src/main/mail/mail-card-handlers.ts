import type { BeforeDecisionResult, InboxCardHandler } from '../inbox/inbox-card-handlers'
import type { InboxCardsApi } from '../inbox/inbox-card-service'
import type { MailCardFiler } from './mail-follow-through'

/**
 * The mail kinds' card handlers, composed into the registry in `index.ts`
 * alongside the default registry rather than inside the shared registry
 * file. Both decisions on a follow-up card mark its thread handled, via a
 * before-effect: the mark lands before the status change inside the same
 * transaction, so a refusal (or a failed mark) leaves the card waiting
 * instead of decided-but-unhandled. The digest is a pure acknowledgement.
 */

/** Marks one mail thread handled; false means the card must stay waiting. */
export type MarkThreadHandled = (thread: string) => boolean

const REFUSAL = 'Nexuus could not mark this thread handled, so the suggestion is still waiting.'

export const createMailCardHandlers = (
  markThreadHandled: MarkThreadHandled,
): ReadonlyMap<string, InboxCardHandler> => {
  const before: (
    card: Parameters<NonNullable<InboxCardHandler['beforeAccept']>>[0],
  ) => BeforeDecisionResult = (card) => {
    const thread = card.meta.thread
    if (typeof thread !== 'string' || thread.trim() === '') {
      return {
        ok: false,
        reason: 'This suggestion does not name its mail thread, so nothing was marked handled.',
      }
    }
    try {
      return markThreadHandled(thread) ? { ok: true } : { ok: false, reason: REFUSAL }
    } catch {
      return { ok: false, reason: REFUSAL }
    }
  }
  return new Map<string, InboxCardHandler>([
    ['mail_digest', { editable: false }],
    ['mail_follow_up', { editable: false, beforeAccept: before, beforeDismiss: before }],
  ])
}

/**
 * The filer behind MailWatch's port: any-status dedupe first (dismissed and
 * accepted suppress a refile too), then the ordinary card add, which keeps
 * its own waiting/accepted guard as a second lock.
 */
export const createMailCardFiler = (
  cards: Pick<InboxCardsApi, 'add' | 'findByDedupeKeyAnyStatus'>,
): MailCardFiler => ({
  fileCards: (inputs) => {
    for (const input of inputs) {
      if (input.dedupeKey && cards.findByDedupeKeyAnyStatus(input.dedupeKey) !== null) {
        continue
      }
      cards.add(input)
    }
  },
})
