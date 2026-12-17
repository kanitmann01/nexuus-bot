import { z } from 'zod'
import { ipcResultSchema } from './ipc-contract'

/**
 * The suggestion-card surface shared by main, preload and renderer.
 *
 * Cards are a separate store from the mail-owned inbox lines. Ids are random
 * and content-free because they land in feedback events and the activity
 * trail. Kinds beyond `suggestion` are registered shells only in this item:
 * a kind with no handler yet renders as a plain suggestion with the ordinary
 * lifecycle controls and no dead special buttons.
 */

export const INBOX_CARD_TITLE_MAX = 200
export const INBOX_CARD_BODY_MAX = 4000
export const INBOX_CARD_ACTION_LABEL_MAX = 80
export const INBOX_CARD_DRAFT_MAX = 4000
export const INBOX_CARD_META_MAX_BYTES = 8192
export const INBOX_CARD_INSTRUCTION_MAX = 1000
export const INBOX_CARD_KIND_MAX = 64
export const INBOX_CARD_ORIGIN_MAX = 64
export const INBOX_CARD_DEDUPE_MAX = 200
export const INBOX_CARD_ID_MAX = 128
export const INBOX_CARD_NEW_CAP = 999

/** The kinds the shell knows about; handlers for all but suggestion land later. */
export const INBOX_CARD_KINDS = [
  'suggestion',
  'brief',
  'source_problem',
  'mail_digest',
  'mail_follow_up',
  'skill_proposal',
  'memory_draft',
  'update_consent',
] as const
export type InboxCardKind = (typeof INBOX_CARD_KINDS)[number]

export const inboxCardStatusSchema = z.enum(['waiting', 'accepted', 'dismissed'])
export type InboxCardStatus = z.infer<typeof inboxCardStatusSchema>

/** One stored suggestion card as the bridge carries it. Epoch milliseconds. */
export const inboxCardSchema = z.object({
  id: z.string(),
  kind: z.string(),
  origin: z.string(),
  title: z.string(),
  body: z.string(),
  actionLabel: z.string(),
  status: inboxCardStatusSchema,
  createdAt: z.number(),
  windowHours: z.number(),
  notifiedAt: z.number().nullable(),
  dismissedAt: z.number().nullable(),
  acceptedAt: z.number().nullable(),
  draft: z.string().nullable(),
  snoozedUntil: z.number().nullable(),
  dedupeKey: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()),
  /** True while the budget has marked this waiting card New. */
  isNew: z.boolean(),
  /** Whether the kind's handler allows editing the draft. */
  editable: z.boolean(),
  /** A handler's primary link, when it has one; null means no special button. */
  primaryHref: z.string().nullable(),
})
export type InboxCard = z.infer<typeof inboxCardSchema>

/** Waiting cards (actively snoozed hidden), the dismissed shelf, and the bounded new count. */
export const inboxCardSeenReceiptSchema = z.uuid().brand<'InboxCardSeenReceipt'>()
export type InboxCardSeenReceipt = z.infer<typeof inboxCardSeenReceiptSchema>

export const inboxCardsDataSchema = z.object({
  waiting: z.array(inboxCardSchema),
  dismissed: z.array(inboxCardSchema),
  newSinceLooked: z
    .strictObject({
      count: z.number().int().min(1).max(INBOX_CARD_NEW_CAP),
      more: z.boolean(),
      receipt: inboxCardSeenReceiptSchema,
    })
    .nullable(),
})
export type InboxCardsData = z.infer<typeof inboxCardsDataSchema>

export const inboxCardsResultSchema = ipcResultSchema(inboxCardsDataSchema)
export type InboxCardsResult = z.infer<typeof inboxCardsResultSchema>

/** `inbox:cards` takes no arguments; the read itself returns due snoozes and may spend the budget. */
export const inboxCardsRequestSchema = z.void()

export const inboxCardSeenRequestSchema = z.strictObject({ receipt: inboxCardSeenReceiptSchema })
export type InboxCardSeenRequest = z.infer<typeof inboxCardSeenRequestSchema>
export const inboxCardSeenResultSchema = ipcResultSchema(z.object({ acknowledged: z.boolean() }))
export type InboxCardSeenResult = z.infer<typeof inboxCardSeenResultSchema>

export const inboxCardIdRequestSchema = z.strictObject({
  id: z.string().trim().min(1).max(INBOX_CARD_ID_MAX),
})
export type InboxCardIdRequest = z.infer<typeof inboxCardIdRequestSchema>

export const inboxCardEditRequestSchema = z.strictObject({
  id: z.string().trim().min(1).max(INBOX_CARD_ID_MAX),
  draft: z.string().max(INBOX_CARD_DRAFT_MAX),
})
export type InboxCardEditRequest = z.infer<typeof inboxCardEditRequestSchema>

export const inboxCardSnoozeRequestSchema = z.strictObject({
  id: z.string().trim().min(1).max(INBOX_CARD_ID_MAX),
  until: z.enum(['hour', 'morning']),
})
export type InboxCardSnoozeRequest = z.infer<typeof inboxCardSnoozeRequestSchema>

export const inboxCardMoreInfoRequestSchema = z.strictObject({
  id: z.string().trim().min(1).max(INBOX_CARD_ID_MAX),
  instruction: z.string().trim().min(1).max(INBOX_CARD_INSTRUCTION_MAX),
})
export type InboxCardMoreInfoRequest = z.infer<typeof inboxCardMoreInfoRequestSchema>

/**
 * One card action's typed outcome. A replay refusal carries the card's current
 * state; `card` is null only when there is no card to carry (not found, gone).
 */
export const inboxCardActionDataSchema = z.object({
  outcome: z.enum([
    'decided',
    'edited',
    'snoozed',
    'more-info',
    'restored',
    'already-decided',
    'refused',
    'not-found',
    'gone',
  ]),
  card: inboxCardSchema.nullable(),
  reason: z.string().nullable(),
})
export type InboxCardActionData = z.infer<typeof inboxCardActionDataSchema>
export type InboxCardActionOutcome = InboxCardActionData['outcome']

export const inboxCardActionResultSchema = ipcResultSchema(inboxCardActionDataSchema)
export type InboxCardActionResult = z.infer<typeof inboxCardActionResultSchema>
