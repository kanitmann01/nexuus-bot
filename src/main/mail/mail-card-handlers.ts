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

/**
 * How a follow-up card names its thread: the full thread key when the card's
 * meta cap allowed it, and always the sha256 of the thread key. Either one
 * alone is enough to find the thread; the resolver prefers the name when it
 * agrees with the hash.
 */
export interface MailThreadRef {
  readonly thread?: string | undefined
  readonly threadHash?: string | undefined
}

/** Marks one mail thread handled; false means the card must stay waiting. */
export type MarkThreadHandled = (ref: MailThreadRef) => boolean

const THREAD_HASH_PATTERN = /^[0-9a-f]{64}$/

const REFUSAL = 'Nexuus could not mark this thread handled, so the suggestion is still waiting.'

export const createMailCardHandlers = (
  markThreadHandled: MarkThreadHandled,
): ReadonlyMap<string, InboxCardHandler> => {
  const before: (
    card: Parameters<NonNullable<InboxCardHandler['beforeAccept']>>[0],
  ) => BeforeDecisionResult = (card) => {
    const thread = typeof card.meta.thread === 'string' ? card.meta.thread : undefined
    const threadHash =
      typeof card.meta.threadHash === 'string' && THREAD_HASH_PATTERN.test(card.meta.threadHash)
        ? card.meta.threadHash
        : undefined
    if ((thread === undefined || thread.trim() === '') && threadHash === undefined) {
      return {
        ok: false,
        reason: 'This suggestion does not name its mail thread, so nothing was marked handled.',
      }
    }
    try {
      const marked = markThreadHandled({
        ...(thread !== undefined && thread.trim() !== '' ? { thread } : {}),
        ...(threadHash !== undefined ? { threadHash } : {}),
      })
      return marked ? { ok: true } : { ok: false, reason: REFUSAL }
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
 * its own waiting/accepted guard as a second lock. A refused add is logged
 * with its kind and the plain reason only (never a title or body, which can
 * carry a subject); filing never throws, so one bad card cannot stop the
 * rest of the batch or turn a good mail pass into an error state.
 */
export const createMailCardFiler = (
  cards: Pick<InboxCardsApi, 'add' | 'findByDedupeKeyAnyStatus'>,
): MailCardFiler => ({
  fileCards: (inputs) => {
    for (const input of inputs) {
      try {
        if (input.dedupeKey && cards.findByDedupeKeyAnyStatus(input.dedupeKey) !== null) {
          continue
        }
        const result = cards.add(input)
        if (result.outcome === 'invalid') {
          console.error(`Mail card filing refused (${input.kind}): ${result.reason}`)
        }
      } catch (error) {
        console.error(`Mail card filing failed (${input.kind})`, error)
      }
    }
  },
})
