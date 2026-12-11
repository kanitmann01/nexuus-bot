import { z } from 'zod'
import { commitmentTextSchema } from './commitment'
import { MAIL_THREAD_ITEM_PREFIX } from './mail'

/**
 * The closed action set the agent may propose. Every action is local and
 * reversible enough to need an explicit approval; a proposal is never authority
 * to execute it, only a request that main decides on.
 */

/** Inbox ids are matched verbatim against a fixed alphabet, never trimmed. */
export const actionItemIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/)

/** A commitment is addressed by the uuid the store gave it. */
export const commitmentIdSchema = z.string().uuid()

const inboxMarkReadParamsSchema = z.strictObject({ itemId: actionItemIdSchema })
const commitmentAddParamsSchema = z.strictObject({ text: commitmentTextSchema })
const commitmentChangeParamsSchema = z.strictObject({ commitmentId: commitmentIdSchema })

/** One header line: no line break and no NUL can be smuggled into a header or a JSON key. */
const singleLine = (value: string): boolean => !/[\r\n]/.test(value) && !value.includes('\u0000')

/**
 * The bare address inside a recipient value, or null when there is none. The
 * `<...>` group wins when present (a display name may surround it); the value
 * itself must then look like `local@domain.tld`. Shared with the draft writer,
 * which needs the same answer at execution time.
 */
export const extractAddress = (to: string): string | null => {
  const trimmed = to.trim()
  const bracketed = /<([^<>]*)>/.exec(trimmed)
  const address = (bracketed?.[1] ?? trimmed).trim()
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address) ? address : null
}

/**
 * Field caps for a proposed mail action. They bound one model payload: a
 * recipient fits a long display name plus an address, a subject one line, and
 * a body stays short enough to read on a card.
 */
export const MAX_MAIL_TO = 320
export const MAX_MAIL_SUBJECT = 200
export const MAX_MAIL_BODY = 1000
/** How much of the body the approval card shows before it cuts with one ellipsis. */
export const MAIL_PREVIEW_MAX = 400

const mailToSchema = z
  .string()
  .trim()
  .min(3)
  .max(MAX_MAIL_TO)
  .refine(singleLine)
  .refine((value) => extractAddress(value) !== null)
const mailSubjectSchema = z.string().trim().min(1).max(MAX_MAIL_SUBJECT).refine(singleLine)
const mailBodySchema = z.string().trim().min(1).max(MAX_MAIL_BODY)

/**
 * A mail thread's inbox id, matched verbatim: the mail watch owns the prefix
 * and a real id carries a colon and spaces, so the 32 character alphabet of
 * `actionItemIdSchema` cannot carry it. 4096 matches the mail IPC request.
 */
export const mailThreadItemIdSchema = z
  .string()
  .max(4096)
  .refine((value) => value.startsWith(MAIL_THREAD_ITEM_PREFIX))
  .refine((value) => value.length > MAIL_THREAD_ITEM_PREFIX.length)
  .refine(singleLine)

const mailSendParamsSchema = z.strictObject({
  to: mailToSchema,
  subject: mailSubjectSchema,
  body: mailBodySchema,
})
const mailReplyParamsSchema = z.strictObject({
  itemId: mailThreadItemIdSchema,
  body: mailBodySchema,
})
const mailFileParamsSchema = z.strictObject({ itemId: mailThreadItemIdSchema })

export const actionPayloadSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inbox.mark_read'), params: inboxMarkReadParamsSchema }),
  z.strictObject({ action: z.literal('commitment.add'), params: commitmentAddParamsSchema }),
  z.strictObject({
    action: z.literal('commitment.complete'),
    params: commitmentChangeParamsSchema,
  }),
  z.strictObject({ action: z.literal('commitment.dismiss'), params: commitmentChangeParamsSchema }),
  z.strictObject({ action: z.literal('mail.send'), params: mailSendParamsSchema }),
  z.strictObject({ action: z.literal('mail.reply'), params: mailReplyParamsSchema }),
  z.strictObject({ action: z.literal('mail.file'), params: mailFileParamsSchema }),
])

export type ActionPayload = z.infer<typeof actionPayloadSchema>

/** Main generates proposal ids as UUIDv4; they are never model- or renderer-chosen. */
export const proposalIdSchema = z.uuid({ version: 'v4' })

/** Lowercase hex SHA-256 of the canonical `{ action, params }` payload. */
export const payloadHashSchema = z.string().regex(/^[0-9a-f]{64}$/)

const proposalFields = {
  proposalId: proposalIdSchema,
  requestId: proposalIdSchema,
  payloadHash: payloadHashSchema,
}

/** What main publishes on `action:proposed`. Notification only, never authority. */
export const proposalSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...proposalFields,
    action: z.literal('inbox.mark_read'),
    params: inboxMarkReadParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('commitment.add'),
    params: commitmentAddParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('commitment.complete'),
    params: commitmentChangeParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('commitment.dismiss'),
    params: commitmentChangeParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('mail.send'),
    params: mailSendParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('mail.reply'),
    params: mailReplyParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('mail.file'),
    params: mailFileParamsSchema,
  }),
])

export type Proposal = z.infer<typeof proposalSchema>

/**
 * The identity a proposal is about, recorded with the owner's decision. A
 * decided draft is durable by its whole content: recipient and subject alone
 * would silence every later draft to the same person, and a reply or file by
 * the thread alone would silence later work on it.
 */
export const proposalTarget = (payload: ActionPayload): string => {
  switch (payload.action) {
    case 'inbox.mark_read':
      return payload.params.itemId
    case 'commitment.add':
      return payload.params.text
    case 'mail.send':
      return [payload.params.to, payload.params.subject, payload.params.body].join('\u001f')
    case 'mail.reply':
      return [payload.params.itemId, payload.params.body].join('\u001f')
    case 'mail.file':
      return payload.params.itemId
    default:
      return payload.params.commitmentId
  }
}

/** Approve/dismiss echo only the proposal id and its binding hash. */
export const approveActionRequestSchema = z.strictObject({
  proposalId: proposalIdSchema,
  payloadHash: payloadHashSchema,
})

export type ApproveActionRequest = z.infer<typeof approveActionRequestSchema>

export const dismissActionRequestSchema = approveActionRequestSchema

export type DismissActionRequest = z.infer<typeof dismissActionRequestSchema>

export const approveActionDataSchema = z.strictObject({
  proposalId: proposalIdSchema,
  /** `saved`: the local effect happened (a draft is on disk), the hand-off did not. */
  status: z.enum(['executed', 'cancelled', 'saved']),
})

export type ApproveActionData = z.infer<typeof approveActionDataSchema>

export const dismissActionDataSchema = z.strictObject({
  proposalId: proposalIdSchema,
  status: z.literal('dismissed'),
})

export type DismissActionData = z.infer<typeof dismissActionDataSchema>
