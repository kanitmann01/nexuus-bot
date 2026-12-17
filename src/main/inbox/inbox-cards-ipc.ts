import type { IpcError } from '../../shared/ipc-contract'
import { isAllowedNavigationTarget, type NavigationTargets } from '../security'

const failure = (code: IpcError['code'], message: string): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message },
})

import {
  type InboxCardActionResult,
  type InboxCardSeenResult,
  type InboxCardsResult,
  inboxCardActionDataSchema,
  inboxCardActionResultSchema,
  inboxCardEditRequestSchema,
  inboxCardIdRequestSchema,
  inboxCardMoreInfoRequestSchema,
  inboxCardSeenRequestSchema,
  inboxCardSnoozeRequestSchema,
  inboxCardsDataSchema,
  inboxCardsRequestSchema,
  inboxCardsResultSchema,
} from '../../shared/inbox-cards'
import type { InboxCardsApi } from './inbox-card-service'

/** The trust and payload checks every card handler runs first. */
interface CardInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly cards?: InboxCardsApi | undefined
}

type LookInput = CardInput & { readonly owner: object }

const trusted = (input: CardInput): boolean =>
  input.senderUrl !== null && isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)

const INVALID = (): InboxCardActionResult =>
  failure('INVALID_PAYLOAD', 'The request payload is not valid.')

/** `inbox:cards`: the read returns due snoozes and may spend the budget once. */
export const handleInboxCards = (input: LookInput): InboxCardsResult => {
  if (!trusted(input))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  if (!inboxCardsRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.cards) return failure('INTERNAL', 'Suggestion cards are unavailable.')
  return { ok: true, data: inboxCardsDataSchema.parse(input.cards.list(input.owner)) }
}

export const handleInboxCardSeen = (input: LookInput): InboxCardSeenResult => {
  if (!trusted(input))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  const request = inboxCardSeenRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.cards) return failure('INTERNAL', 'Suggestion cards are unavailable.')
  return {
    ok: true,
    data: { acknowledged: input.cards.acknowledgeLooked(input.owner, request.data.receipt) },
  }
}

const decide = (
  input: CardInput,
  run: (cards: InboxCardsApi, id: string) => ReturnType<InboxCardsApi['accept']>,
): InboxCardActionResult => {
  if (!trusted(input))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  const request = inboxCardIdRequestSchema.safeParse(input.payload)
  if (!request.success) return INVALID()
  if (!input.cards) return failure('INTERNAL', 'Suggestion cards are unavailable.')
  return { ok: true, data: inboxCardActionDataSchema.parse(run(input.cards, request.data.id)) }
}

/** `inbox:card-accept`: waiting-only; a replay refuses with the current state. */
export const handleInboxCardAccept = (input: CardInput): InboxCardActionResult =>
  decide(input, (cards, id) => cards.accept(id))

/** `inbox:card-dismiss`: waiting-only; a replay refuses with the current state. */
export const handleInboxCardDismiss = (input: CardInput): InboxCardActionResult =>
  decide(input, (cards, id) => cards.dismiss(id))

/** `inbox:card-restore`: within 30 days; after that the card is gone, plainly. */
export const handleInboxCardRestore = (input: CardInput): InboxCardActionResult =>
  decide(input, (cards, id) => cards.restore(id))

/** `inbox:card-edit`: a bounded draft, still waiting. */
export const handleInboxCardEdit = (input: CardInput): InboxCardActionResult => {
  if (!trusted(input))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  const request = inboxCardEditRequestSchema.safeParse(input.payload)
  if (!request.success) return INVALID()
  if (!input.cards) return failure('INTERNAL', 'Suggestion cards are unavailable.')
  return {
    ok: true,
    data: inboxCardActionDataSchema.parse(input.cards.edit(request.data.id, request.data.draft)),
  }
}

/** `inbox:card-snooze`: one hour, or tomorrow 08:00 local. */
export const handleInboxCardSnooze = (input: CardInput): InboxCardActionResult => {
  if (!trusted(input))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  const request = inboxCardSnoozeRequestSchema.safeParse(input.payload)
  if (!request.success) return INVALID()
  if (!input.cards) return failure('INTERNAL', 'Suggestion cards are unavailable.')
  return {
    ok: true,
    data: inboxCardActionDataSchema.parse(input.cards.snooze(request.data.id, request.data.until)),
  }
}

/** `inbox:card-more-info`: saves the bounded instruction, ends snooze, no model call. */
export const handleInboxCardMoreInfo = (input: CardInput): InboxCardActionResult => {
  if (!trusted(input))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  const request = inboxCardMoreInfoRequestSchema.safeParse(input.payload)
  if (!request.success) return INVALID()
  if (!input.cards) return failure('INTERNAL', 'Suggestion cards are unavailable.')
  return {
    ok: true,
    data: inboxCardActionDataSchema.parse(
      input.cards.moreInfo(request.data.id, request.data.instruction),
    ),
  }
}

export { inboxCardActionResultSchema, inboxCardsResultSchema }
