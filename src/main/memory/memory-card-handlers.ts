import type { InboxCardHandler } from '../inbox/inbox-card-handlers'
import type { InboxCardRecord } from '../inbox/inbox-card-store'
import { type CaptureMemoryKind, reasonFor } from './memory-capture'
import type { MemoryGate } from './memory-gate'

/**
 * The memory_draft card handler. Saving a card is the owner's review act, so
 * the gate write runs in main as actor agent inside beforeAccept: the card
 * service runs it in the same transaction as the status change, so a gate
 * refusal leaves the card waiting and a write commits or rolls back with the
 * accepted status.
 */

const DEFAULT_REASON = 'The owner saved this memory draft after reviewing it.'

const metaKind = (card: InboxCardRecord): CaptureMemoryKind =>
  card.meta.memKind === 'preference' ? 'preference' : 'fact'

const metaReason = (card: InboxCardRecord): string =>
  typeof card.meta.reason === 'string' && card.meta.reason.trim().length > 0
    ? card.meta.reason
    : reasonFor(metaKind(card))

/**
 * The text being saved: the owner's edited draft when one is present (even
 * when edited down to empty, which then refuses), else the staged wording.
 */
export const draftTextFor = (card: InboxCardRecord): string => {
  if (card.draft !== null) return card.draft.trim()
  if (typeof card.meta.factText === 'string' && card.meta.factText.trim().length > 0)
    return card.meta.factText.trim()
  return (card.body.split('\n')[0] ?? '').trim()
}

export const createMemoryDraftHandler = (memory: MemoryGate): InboxCardHandler => ({
  editable: true,
  beforeAccept: (card) => {
    const text = draftTextFor(card)
    if (text.length === 0)
      return { ok: false, reason: 'That memory draft is empty, so nothing was saved.' }
    const result = memory.request({
      op: 'remember',
      actor: 'agent',
      kind: metaKind(card),
      content: text,
      reason: metaReason(card),
    })
    if (!result.ok) return { ok: false, reason: result.error.message }
    return { ok: true }
  },
})

export { DEFAULT_REASON }
